# F20 — Loyalty, Rewards & Referrals

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-17, C-25**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Layer:** 5 Growth · **Dashboard:** Store · **Owner tables:** see §5 · **Depends on:** F13, F14, F15, F18, F19 (see §2)

---

## 1. Summary

### 1.1 Purpose
A native points-based loyalty club with tiers, a rewards catalog and a refer-a-friend program, fully wired into checkout pricing (01 §6.3 step 4), discounts (F13), customer profiles (F14) and automation (F19). Merchants configure the program through a wizard; shoppers see balance, tier progress and rewards through the Storefront API; F19 journeys react to every loyalty event (points expiring, tier upgrade, referral rewarded).

### 1.2 In scope
- One **loyalty program** per environment: points naming, per-channel earn rate & point value, earn basis, rounding, pending period, reversal policy, enrollment (automatic / opt-in), guest-earning claim.
- **Earn rules**: purchase (with category/product/brand/collection multipliers, tier multipliers, campaign date ranges), signup, newsletter opt-in, first order, review, photo review, birthday, account anniversary, social follow, custom tracked event; caps per period; budgets.
- **Tiers**: qualification by points / spend / order count over rolling 12 months, calendar year or lifetime; benefits (earn multiplier, free shipping, tier-exclusive promotions, early access, birthday gift, custom perks); retention, grace, downgrade; manual assignment & lock.
- **Rewards catalog**: fixed amount off, % off, free shipping, free product (F13 gift line), gift card, store credit, custom (manual fulfilment). Two redemption flows: **in-checkout points slider / reward apply** and **redeem in account → unique voucher code**.
- **Points ledger**: immutable entries; earn **lots** with expiry; FIFO (earliest-expiry-first) consumption; available / pending / held balances; idempotency by source event; negative balance (debt) handling.
- **Expiry policies**: none, fixed months per lot, inactivity reset; expiring-soon events for F19.
- Admin adjustments with reason codes & audit; bulk balance import (F23); exports.
- **Member Storefront API**: balance, pending, history, tier progress, rewards, redeem, referral code/link.
- **Referral program**: referrer & referee rewards (points, voucher, store credit), qualification (first paid order past return window, min value), caps, codes & links with click tracking, lifecycle state machine, fraud checks (self-referral by email / address / payment fingerprint / device / IP, disposable email, velocity), manual review queue.
- **Liability & breakage reporting**, loyalty analytics.
- Events for F19 and webhooks; dashboard UI.

### 1.3 Out of scope (v1)
- Multiple concurrent programs per environment (data model allows `program_id` everywhere; v1 enforces 1).
- Paid membership / subscription loyalty (VIP fee) — noted in Open questions.
- Coalition / cross-store point sharing; point transfers between members; family accounts.
- Points-for-cash payout; points as payment *tender* (points are always a **discount**, 01 §6.3).
- POS / offline earning (only via `loyalty.points_adjust` API or custom events).
- Gamification badges/challenges beyond earn rules.
- Social follow verification via network APIs (honour-system + rate limits only).

## 2. Dependencies

| Module | Direction | What |
|---|---|---|
| F02 | requires | Permissions catalog, audit log for every admin mutation |
| F04 | requires | Event bus (`domain_event` outbox), webhooks, MCP tool exposure, idempotency |
| F05 | requires | `channel` (currency), `store_settings.timezone` (birthday/period boundaries), `exchange_rate` (spend metric across currencies) |
| F07 / F08 | requires | `product_variant`, `product`, `category`, `collection`, `brand` selectors for multipliers & free-product rewards; early access collections |
| F09 | requires | `asset` for tier icons / reward images |
| F13 | requires | Voucher code issuance from template voucher, gift card issue, store credit credit, AppliedDiscount `source=loyalty`, system promotions for tier free shipping, segment-based promotion eligibility |
| F14 | requires | `customer` (birth_date, email, is_guest_profile), `customer.created/updated/deleted`, `review.published` |
| F15 | requires / consumes F20 | Checkout calls `loyalty.checkout_quote`, `checkout.loyalty_points_apply/remove`, `checkout.loyalty_reward_apply/remove`, `loyalty.early_access_check` |
| F16 | reads | Payment method fingerprint for referral fraud checks |
| F18 | requires | `order.created/paid/fulfilled/cancelled/refunded`, `order.fulfillment.delivered`, `order.return.completed`; `channel_order_settings.return_window_days`; order line snapshots & discount allocations |
| F19 | bidirectional | F20 consumes `messaging.consent.changed`, `tracking.event.recorded`; calls `segment.create_system`, `person.identity_signals`; F19 consumes all F20 events, calls `loyalty.points_adjust`, `loyalty.member.get_summary`, segment condition `loyalty` |
| F22 | consumer | Analytics rollups of loyalty events; liability report embedded in reports |
| F23 | consumer | Import of balances/members; exports of members, ledger, referrals |
| F25 | requires | Dashboard shell, navigation entry "Marketing → Loyalty" |

**Consumers of F20:** F13 (tier segments in eligibility), F15 (checkout), F19 (journeys, Liquid `loyalty` object, segments), F22, F23, webhooks.

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Program** | `loyalty_program` row — the environment's single loyalty club configuration. |
| **Program channel** | `loyalty_program_channel` — per-channel economics: earn rate (points per currency unit), point value (redemption value of 1 point in channel currency), min redeem, max % of order payable by points. |
| **Member** | `loyalty_member` — a customer enrolled in the program. Guests (`customer.is_guest_profile = true`) are never members. |
| **Earn basis** | The monetary amount of an order that earns points. Default: **paid merchandise subtotal after all discounts, excluding shipping, taxes, gift-card products and the portion paid by gift cards**. Configurable. |
| **Ledger entry** | Immutable `loyalty_points_ledger` row; signed `points`. Credits create a **lot**; debits record `lot_allocations`. |
| **Lot** | `loyalty_points_lot` — one credit's remaining points with its own `available_at` and `expires_at`. Mutable `points_remaining`. |
| **Pending points** | Credited but not yet redeemable (inside the pending period / return window). |
| **Available points** | Redeemable now. |
| **Held points** | Points reserved by an active checkout redemption (`loyalty_redemption.status = held`); not spendable elsewhere; not yet debited. |
| **Spendable balance** | `balance_available − balance_held`. |
| **Debt** | Points owed after a reversal exceeded the available balance (`loyalty_member.points_debt`). Repaid from future credits. |
| **FIFO consumption** | Debits consume available lots ordered by `expires_at ASC NULLS LAST, available_at ASC, id ASC` (earliest-expiring first). |
| **Tier** | Status level (`loyalty_tier`), rank 0 = base tier. |
| **Qualifying value** | Metric (points earned / spend / orders) accumulated in the tier period. |
| **Grace** | Period after a tier would be lost during which the member keeps it (`tier_grace_until`). |
| **Reward** | Catalog item (`loyalty_reward`) purchasable with points. |
| **Redemption** | `loyalty_redemption` — exchange of points for a reward or checkout discount. |
| **Points slider** | Checkout UX: choose N points to convert into an order discount at `point_value`. |
| **Referrer / referee** | Existing customer who shares a code / new customer who uses it. |
| **Referral qualification** | Referee's first order is paid, ≥ min value and past the return window without full refund. |
| **Breakage** | Points that expire unredeemed; breakage rate = expired / (expired + redeemed) over a period. |
| **Liability** | Outstanding points × point value (optionally × (1 − expected breakage)). |
| **Tier segment** | System segment in F19 (`loyalty_tier:{tier_id}`) mirroring tier membership; referenced by F13 promotion eligibility. |

## 4. User stories

### Merchant admin
- US-F20-01 As an admin I set up a loyalty club via a wizard (name of points, earn rate per channel, point value, expiry, tiers, rewards) and launch it, so customers start earning immediately.
- US-F20-02 I decide whether all registered customers are auto-enrolled or must opt in.
- US-F20-03 I configure that points become available only after the return window, so returned orders do not produce spendable points.
- US-F20-04 I see the program's outstanding liability and breakage to report to finance.
- US-F20-05 I pause the program (earning and redemption stop, balances kept) during a migration.

### Marketer
- US-F20-10 I create a "Double points weekend" campaign rule for 2026-12-05..07, only for the "Winter" collection.
- US-F20-11 I give Gold members 1.5× earn and free shipping, and a Gold-only promotion in F13.
- US-F20-12 I add a reward "20 PLN off for 400 Stars" and "Free tote bag for 800 Stars".
- US-F20-13 I award 50 points for every published review, 100 for photo reviews, max 5 per month.
- US-F20-14 I launch refer-a-friend: friend gets 15 % off first order, referrer gets 500 points after the friend's order passes the return window.
- US-F20-15 I use F19 journeys "points expiring" and "tier upgraded" with the member's balance in Liquid.

### Support agent
- US-F20-20 I open a member, see their ledger with sources, and grant 200 goodwill points with a reason.
- US-F20-21 I cancel an unused reward voucher and return the points.
- US-F20-22 I review referrals flagged as suspicious and approve or reject them.

### Developer
- US-F20-30 I award points for an offline event via `loyalty.points_adjust` with an idempotency key.
- US-F20-31 I send a server-side tracked event `app_installed` and a custom earn rule awards 100 points.
- US-F20-32 I import 40 000 members with balances from a previous loyalty provider.
- US-F20-33 I receive `loyalty.tier_changed` webhooks to sync tiers to my CRM.

### Shopper
- US-F20-40 I see my balance, pending points (with dates), tier and how far I am from the next tier.
- US-F20-41 In checkout I move a slider to pay part of my order with points.
- US-F20-42 I redeem points for a voucher code in my account and use it later.
- US-F20-43 I get my referral link, share it, and see how many friends joined and how many points I earned.
- US-F20-44 After creating an account I get points for my past guest orders placed with the same email.

### AI agent (MCP)
- US-F20-50 An agent answers "how many Gold members have > 1 000 points expiring this month" via `loyalty_member_list` filters.
- US-F20-51 An agent simulates "what if earn rate becomes 2 pts/PLN" with `loyalty_program_simulate` before a human approves the change.

## 5. Data model

All tables are environment-scoped (`environment_id NOT NULL`, 01 §1) and carry **standard columns** (01 §4: `id`, `environment_id`, `created_at`, `updated_at`, `created_by`, `updated_by`, `version`, `metadata`, `private_metadata`) unless stated otherwise. Ledger and lot tables are listed explicitly because they deviate (ledger is append-only).

Prefixes (registry): `loyalty_program` `lpg`, `loyalty_tier` `ltr`, `loyalty_member` `lmb`, `loyalty_earn_rule` `ler`, `loyalty_reward` `lrw`, `loyalty_redemption` `lrd`, `referral_program` `rfp`, `referral` `rfl`. **Proposed** (Open questions): `loyalty_points_ledger` `lle`, `loyalty_points_lot` `llt`, `referral_code` `rfc`.

### 5.1 `loyalty_program`
Purpose: single program configuration per environment.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | ≤ 120 | Internal + storefront program name ("Stars Club") **[T]** |
| `status` | enum(draft\|active\|paused\|archived) | N | `draft` | | See §7.1 |
| `points_name` | text | N | `'points'` | ≤ 32 | Plural label ("Stars") **[T]** |
| `points_name_singular` | text | N | `'point'` | ≤ 32 | "Star" **[T]** |
| `enrollment_mode` | enum(automatic\|opt_in) | N | `automatic` | | automatic: every registered customer enrolled on `customer.created`; opt_in: storefront/admin enrollment only |
| `require_marketing_consent_to_enroll` | boolean | N | false | | opt_in UX may require consent; enforced only as storefront flag |
| `allow_guest_earning_claim` | boolean | N | true | | Guest orders (same verified email) credited when account is created |
| `guest_claim_lookback_days` | integer | N | 90 | 0–365 | Only guest orders placed within N days before account creation |
| `earn_basis_tax_mode` | enum(net\|gross) | N | `net` | | Net = excl. tax (default). Gross = incl. tax |
| `earn_include_shipping` | boolean | N | false | | Add shipping (after shipping discounts) to basis |
| `earn_exclude_gift_card_tender` | boolean | N | true | | Subtract amount paid with gift cards from basis |
| `earn_exclude_store_credit_tender` | boolean | N | false | | Subtract amount paid with store credit |
| `earn_excluded_product_kinds` | text[] | N | `'{gift_card}'` | values of `product_type.kind` | Lines of these kinds never earn |
| `earn_trigger` | enum(order_paid\|order_fulfilled) | N | `order_paid` | | When purchase points are credited (as pending) |
| `rounding_mode` | enum(floor\|round_half_up\|ceil) | N | `floor` | | Applied once per computed award |
| `pending_mode` | enum(immediate\|fixed_days\|return_window) | N | `return_window` | | How purchase points become available |
| `pending_days` | integer | N | 0 | 0–365 | Minimum days pending (used by `fixed_days`, and as floor for `return_window`) |
| `delivery_fallback_days` | integer | N | 14 | 1–90 | `return_window` mode: if no delivery event, anchor = fulfilled_at + N days |
| `expiry_policy` | enum(none\|fixed_lot\|inactivity) | N | `fixed_lot` | | §8.6 |
| `expiry_months` | integer | Y | 12 | 1–120; required if fixed_lot | Lot lifetime from `available_at` |
| `inactivity_months` | integer | Y | | 1–60; required if inactivity | All points expire after N months without qualifying activity |
| `inactivity_activity_types` | text[] | N | `'{earn_purchase,redeem}'` | subset of earn_purchase, earn_any, redeem, login | What resets inactivity clock |
| `expiry_warning_days` | integer[] | N | `'{30,7}'` | each 1–180, ≤ 5 values | Offsets for `loyalty.points_expiring` |
| `negative_balance_policy` | enum(allow_debt\|clamp_to_zero) | N | `allow_debt` | | Reversal when points already spent |
| `max_points_per_order` | integer | Y | | > 0 | Hard cap on purchase points per order (all rules) |
| `max_balance` | integer | Y | | > 0 | Credits beyond cap are truncated (ledger note) |
| `restore_points_on_order_cancel` | boolean | N | true | | Committed checkout redemptions returned on cancel |
| `restore_points_on_refund` | boolean | N | true | | Pro-rata return of checkout-redeemed points on refund |
| `restored_expired_grace_days` | integer | N | 30 | 0–365 | Restored points whose lot already expired get a new lot with this lifetime (0 = not restored) |
| `tier_metric` | enum(points\|spend\|orders) | N | `points` | | Tier qualification metric |
| `tier_period` | enum(rolling_12_months\|calendar_year\|lifetime) | N | `rolling_12_months` | | |
| `tier_count_adjustments` | boolean | N | false | | Whether admin adjustments count toward points metric |
| `tier_spend_currency` | char(3) | Y | | FK → currency; required if metric = spend | Spend normalized via F05 `exchange_rate` at order paid date |
| `tier_retention_months` | integer | N | 12 | 1–36 | rolling: achieved tier kept ≥ N months |
| `tier_grace_days` | integer | N | 30 | 0–365 | Extra time before downgrade |
| `tier_downgrade_mode` | enum(one_level\|to_qualified\|never) | N | `to_qualified` | | |
| `liability_currency` | char(3) | N | | FK → currency | Reporting currency for liability |
| `liability_point_value_amount` | numeric(19,4) | N | | > 0 | Value of 1 point in `liability_currency` for reports |
| `expected_breakage_percent` | numeric(7,4) | Y | | 0–100 | Used in "expected liability" |
| `terms_url` | text | Y | | URL | Program T&C link shown in storefront |
| `description` | jsonb | Y | | rich text | Storefront "how it works" **[T]** |
| `launched_at` | timestamptz | Y | | | First activation |
| `paused_at` | timestamptz | Y | | | |

Indexes: `UNIQUE (environment_id)` (v1: one program per env; drop when multi-program).
Translation table `loyalty_program_translation` (01 §12) for `name`, `points_name`, `points_name_singular`, `description` (owned by F20; listed in Open questions as not in registry).

### 5.2 `loyalty_program_channel` — NEW — not in registry
Purpose: per-channel economics; a channel without an enabled row neither earns nor redeems.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | FK → environment | |
| `program_id` | uuid | N | | FK → loyalty_program.id ON DELETE CASCADE | |
| `channel_id` | uuid | N | | FK → channel.id | |
| `currency` | char(3) | N | | = channel.currency (copied, validated) | |
| `is_enabled` | boolean | N | true | | Earning + redemption in this channel |
| `is_redemption_enabled` | boolean | N | true | | Allow earning-only channels (e.g. B2B) |
| `earn_points_per_unit` | numeric(12,4) | N | 1 | > 0 ≤ 10 000 | Points per 1.00 of currency in earn basis (e.g. 1 pt / 1 PLN; 0.25 pt / 1 PLN) |
| `point_value_amount` | numeric(19,4) | N | | > 0 | Redemption value of 1 point in `currency` (e.g. 0.05 PLN) |
| `min_redeem_points` | integer | N | 0 | ≥ 0 | Min points per checkout redemption |
| `redeem_step_points` | integer | N | 1 | ≥ 1 | Slider step (e.g. 50) |
| `max_redeem_percent_of_order` | numeric(7,4) | N | 100 | 0–100 | Max % of the **discountable subtotal** (after steps 1–4 prior discounts) payable by points |
| `min_order_amount_for_redeem` | numeric(19,4) | Y | | ≥ 0 | |
| `created_at`, `updated_at`, `version` | | | | | standard |

Indexes: `UNIQUE (environment_id, program_id, channel_id)`.
Notes: earn rate and point value are independent; effective "return rate" shown in UI = `earn_points_per_unit × point_value_amount` (e.g. 1 × 0.05 = 5 %).

### 5.3 `loyalty_tier`
Purpose: tier ladder with thresholds and benefits.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `name` | text | N | | ≤ 64, unique per program | "Silver" **[T]** |
| `description` | text | Y | | ≤ 1 000 | **[T]** |
| `rank` | smallint | N | | 0–20; unique per program | 0 = base tier (every member) |
| `threshold_value` | numeric(19,4) | N | 0 | ≥ 0; rank 0 ⇒ 0; strictly increasing with rank | In units of program.tier_metric (points / spend in tier_spend_currency / orders) |
| `retention_threshold_value` | numeric(19,4) | Y | | ≤ threshold_value | Lower value needed to **keep** tier at re-evaluation (soft landing); NULL = threshold_value |
| `is_invite_only` | boolean | N | false | | Never auto-qualified; only manual assignment |
| `earn_multiplier` | numeric(6,3) | N | 1.000 | 1–10 | Multiplies purchase points |
| `benefits` | jsonb | N | `'{}'` | schema §5.3.1 | |
| `color_hex` | char(7) | Y | | `#RRGGBB` | Badge color |
| `icon_asset_id` | uuid | Y | | FK → asset.id | |
| `segment_id` | uuid | Y | | FK → segment.id (F19) | System segment `loyalty_tier:{tier_id}` (created by F20 via F19) |
| `free_shipping_promotion_id` | uuid | Y | | FK → promotion.id (F13) | System promotion managed by F20 when benefit enabled |
| `status` | enum(active\|archived) | N | `active` | | Archived tiers: members re-evaluated |

Indexes: `UNIQUE (environment_id, program_id, rank) WHERE status='active'`, `UNIQUE (environment_id, program_id, lower(name)) WHERE status='active'`.
Translation: `loyalty_tier_translation` (`name`, `description`, perks titles inside benefits).

#### 5.3.1 `benefits` JSON schema
```json
{
  "free_shipping": { "enabled": true, "channel_ids": ["chn_PL"], "min_order_amount": {"PLN": "100.00"}, "shipping_method_ids": [] },
  "exclusive_promotions_note": "Promotions are linked in F13 via eligibility.segment_ids = [tier.segment_id]; listed here read-only",
  "early_access": { "enabled": true, "collection_ids": ["col_new_drops"], "hours_before": 48 },
  "birthday_gift": { "enabled": true, "points": 200, "reward_id": "lrw_birthday_tote" },
  "signup_bonus_on_reach": { "points": 100 },
  "custom_perks": [ { "title": "Priority support", "description": "Reply within 4h", "icon": "headset" } ]
}
```
Validation: `hours_before` 1–720; at most 20 custom perks; `birthday_gift.points` 0–100 000; referenced IDs must exist in env.

### 5.4 `loyalty_tier_history` — NEW — not in registry
Purpose: append-only log of member tier changes (tier timeline, analytics, audit).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `member_id` | uuid | N | | FK → loyalty_member.id | |
| `from_tier_id` | uuid | Y | | FK → loyalty_tier.id | NULL on initial |
| `to_tier_id` | uuid | N | | FK → loyalty_tier.id | |
| `direction` | enum(initial\|upgrade\|downgrade\|lateral) | N | | | lateral = tier archived/replaced at same rank |
| `reason` | enum(qualification\|grace_expired\|period_reset\|manual\|program_change\|import) | N | | | |
| `qualifying_value` | numeric(19,4) | Y | | | Metric value at decision |
| `period_start`, `period_end` | date | Y | | | Qualification window used |
| `locked_until` | date | Y | | | For manual changes |
| `note` | text | Y | | ≤ 500 | |
| `actor_type`, `actor_id` | actor_ref | N | | | |
| `occurred_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, member_id, occurred_at DESC)`, `(environment_id, to_tier_id, occurred_at)`.

### 5.5 `loyalty_member`
Purpose: customer enrollment + cached balances (caches are always derivable from ledger/lots; `loyalty.member.recalculate` rebuilds them).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `customer_id` | uuid | N | | FK → customer.id (fixed FK, registry §3) | |
| `status` | enum(active\|suspended\|opted_out\|closed) | N | `active` | | §7.2 |
| `enrolled_at` | timestamptz | N | now() | | |
| `enrollment_source` | enum(auto_signup\|storefront_opt_in\|admin\|import\|journey\|checkout\|referral\|api) | N | | | |
| `suspended_reason` | text | Y | | ≤ 500 | Fraud / abuse |
| `opted_out_at`, `closed_at` | timestamptz | Y | | | |
| `balance_available` | integer | N | 0 | | Σ available lots.points_remaining − points_debt (may be < 0 only if debt) |
| `balance_pending` | integer | N | 0 | ≥ 0 | Σ pending lots |
| `balance_held` | integer | N | 0 | ≥ 0 | Σ redemptions with status held |
| `points_debt` | integer | N | 0 | ≥ 0 | Outstanding reversal debt |
| `lifetime_points_earned` | bigint | N | 0 | | Σ positive earn credits (excl. adjustments, imports unless flagged) |
| `lifetime_points_redeemed` | bigint | N | 0 | | |
| `lifetime_points_expired` | bigint | N | 0 | | |
| `tier_id` | uuid | Y | | FK → loyalty_tier.id | NULL only if program has no tiers |
| `tier_achieved_at` | timestamptz | Y | | | |
| `tier_valid_until` | date | Y | | | Retention end (rolling) or period end (calendar) |
| `tier_grace_until` | date | Y | | | Set when downgrade pending |
| `tier_locked_until` | date | Y | | | Manual assignment lock |
| `tier_qualifying_value` | numeric(19,4) | N | 0 | | Current-period metric cache |
| `tier_qualifying_period_start` | date | Y | | | |
| `next_expiry_on` | date | Y | | | Earliest lot expiry with remaining points |
| `next_expiry_points` | integer | Y | | | Points expiring on that date |
| `last_activity_at` | timestamptz | Y | | | For inactivity expiry |
| `birth_date_changed_at` | timestamptz | Y | | | From `customer.updated` changes; birthday anti-abuse |
| `last_birthday_award_year` | smallint | Y | | | Once per year guard |
| `first_order_awarded` | boolean | N | false | | first_order rule guard |
| `newsletter_awarded` | boolean | N | false | | newsletter rule guard |

Indexes: `UNIQUE (environment_id, program_id, customer_id)`, `(environment_id, tier_id)`, `(environment_id, status)`, `(environment_id, next_expiry_on) WHERE next_expiry_on IS NOT NULL`, `(environment_id, balance_available DESC)`, `(environment_id, last_activity_at)`, `(environment_id, tier_valid_until)`.

### 5.6 `loyalty_earn_rule`
Purpose: configurable earning actions, multipliers and campaigns.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `name` | text | N | | ≤ 120 | **[T]** ("Write a review") |
| `description` | text | Y | | ≤ 500 | Storefront explanation **[T]** |
| `rule_type` | enum(purchase\|signup\|newsletter_opt_in\|first_order\|review\|photo_review\|birthday\|account_anniversary\|social_follow\|custom_event) | N | | | |
| `award_mode` | enum(fixed\|per_currency_unit\|multiplier) | N | | purchase: per_currency_unit or multiplier or fixed (bonus); others: fixed | |
| `points_fixed` | integer | Y | | 1–1 000 000 | For fixed |
| `points_per_unit_override` | numeric(12,4) | Y | | > 0 | For per_currency_unit; NULL = channel earn rate |
| `multiplier` | numeric(6,3) | Y | | 1.001–10 | For multiplier rules |
| `scope` | enum(order\|line) | N | `order` | line only for purchase multiplier/per-unit with product selectors | |
| `conditions` | jsonb | N | `'{}'` | schema §5.6.1 | |
| `stacking` | enum(max\|multiply) | N | `max` | purchase multiplier rules | How campaign multipliers combine (§8.2) |
| `priority` | integer | N | 100 | 0–10 000 | Evaluation & display order (lower first) |
| `is_active` | boolean | N | true | | |
| `starts_at`, `ends_at` | timestamptz | Y | | ends_at > starts_at | Campaign window (evaluated against **order placed_at** for purchase, event time otherwise) |
| `cap_count_per_member` | integer | Y | | ≥ 1 | Max awards per member per cap_period |
| `cap_points_per_member` | integer | Y | | ≥ 1 | Max points per member per cap_period |
| `cap_period` | enum(day\|week\|month\|year\|lifetime) | Y | | required if a cap set | Calendar periods in store timezone |
| `budget_points_total` | bigint | Y | | ≥ 1 | Program-wide budget; rule auto-deactivates when exhausted |
| `awarded_points_total` | bigint | N | 0 | | Cache |
| `awarded_count` | bigint | N | 0 | | Cache |
| `pending_override` | enum(program_default\|immediate) | N | `program_default` | non-purchase default `immediate` | |
| `expiry_months_override` | integer | Y | | 1–120 | Lot expiry for this rule (e.g. promo points 3 months) |
| `show_in_storefront` | boolean | N | true | | Appears in "Ways to earn" |
| `storefront_action` | jsonb | Y | | `{ "url": "...", "network": "instagram", "cta": "Follow" }` **[T] cta** | social_follow / custom CTA |
| `is_system` | boolean | N | false | | Default purchase rule (cannot delete, can edit rate) |

Indexes: `(environment_id, program_id, rule_type, is_active)`, `(environment_id, starts_at, ends_at)`.
Invariant: exactly one `is_system = true` rule with `rule_type = purchase, award_mode = per_currency_unit` per program.

#### 5.6.1 `conditions` JSON schema (all keys optional; AND-combined)
```json
{
  "channel_ids": ["chn_PL"],
  "tier_ids": ["ltr_gold"],
  "segment_ids": ["seg_vip_newsletter"],
  "min_order_amount": { "PLN": "200.00", "EUR": "50.00" },
  "products": {
    "include": { "product_ids": [], "variant_ids": [], "category_ids": ["cat_winter"], "collection_ids": ["col_winter"], "brand_ids": [], "tag_ids": [] },
    "exclude": { "product_ids": ["prd_clearance_1"], "category_ids": [] }
  },
  "order_number_in_lifetime": { "op": "eq", "value": 1 },
  "review": { "min_rating": 1, "min_body_length": 50, "require_verified_purchase": true, "require_media": false },
  "event": {
    "name": "app_installed",
    "property_filters": [ { "path": "platform", "op": "in", "value": ["ios", "android"] } ],
    "require_trusted_source": true
  },
  "birthday": { "days_before": 0, "min_membership_days": 30, "birth_date_stable_days": 30 },
  "anniversary": { "basis": "account_created" },
  "social": { "network": "instagram" }
}
```
Operators for `property_filters`: `eq, neq, in, nin, gt, gte, lt, lte, exists, contains`. Max 10 filters. Category include matches descendants.

### 5.7 `loyalty_reward`
Purpose: rewards catalog.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `name` | text | N | | ≤ 120 | **[T]** |
| `description` | text | Y | | ≤ 1 000 | **[T]** |
| `reward_type` | enum(fixed_amount_off\|percent_off\|free_shipping\|free_product\|gift_card\|store_credit\|custom) | N | | | |
| `points_cost` | integer | N | | 1–10 000 000 | |
| `value_by_currency` | jsonb | Y | | `{"PLN":"20.00"}`; required for fixed_amount_off, gift_card, store_credit | Value per channel currency |
| `percent_value` | numeric(7,4) | Y | | 0.01–100; required for percent_off | |
| `max_discount_by_currency` | jsonb | Y | | | Cap for percent_off |
| `free_product_variant_ids` | uuid[] | Y | | FK each → product_variant.id; required for free_product; ≤ 20 | Shopper chooses one if > 1 |
| `voucher_template_id` | uuid | Y | | FK → voucher.id (F13, `is_template`) | Template defining applicability/min spend/combinability for account-redeemed codes; auto-created if NULL (§8.8) |
| `voucher_validity_days` | integer | N | 90 | 1–730 | Expiry of issued code |
| `min_order_by_currency` | jsonb | Y | | | Min spend to use |
| `redeem_in` | enum(account\|checkout\|both) | N | `both` | gift_card/store_credit/custom ⇒ account | Where it can be redeemed |
| `channel_ids` | uuid[] | Y | | FK → channel.id | NULL = all enabled program channels |
| `tier_ids` | uuid[] | Y | | FK → loyalty_tier.id | Eligibility; NULL = all |
| `min_tier_rank` | smallint | Y | | | Alternative eligibility: rank ≥ |
| `max_per_member` | integer | Y | | ≥ 1 | Limit per member per `limit_period` |
| `limit_period` | enum(day\|week\|month\|year\|lifetime) | Y | | | |
| `stock_total` | integer | Y | | ≥ 0 | Reward inventory (NULL = unlimited) |
| `redeemed_count` | integer | N | 0 | | Cache (committed+issued+used) |
| `refund_points_on_expiry` | boolean | N | false | | Issued code expires unused ⇒ points returned |
| `status` | enum(active\|inactive\|archived) | N | `active` | | |
| `starts_at`, `ends_at` | timestamptz | Y | | | Availability window |
| `image_asset_id` | uuid | Y | | FK → asset.id | |
| `sort` | integer | N | 0 | | |
| `fulfillment_instructions` | text | Y | | ≤ 2 000 | custom: internal instructions for staff |

Indexes: `(environment_id, program_id, status, sort)`, `(environment_id, points_cost)`.

### 5.8 `loyalty_points_ledger` (append-only)
Purpose: immutable source of truth for every points movement. No `updated_at`, `version`; never updated or deleted (GDPR erasure only nulls `note`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (UUIDv7) | |
| `environment_id` | uuid | N | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `member_id` | uuid | N | | FK → loyalty_member.id | |
| `customer_id` | uuid | N | | FK → customer.id | Denormalized |
| `entry_type` | enum(earn\|earn_reversal\|redeem\|redeem_reversal\|expire\|adjust\|import\|debt_settlement) | N | | | |
| `points` | integer | N | | ≠ 0; credits > 0, debits < 0 | |
| `credit_status` | enum(pending\|available) | Y | | credits only | Initial lot status |
| `lot_id` | uuid | Y | | FK → loyalty_points_lot.id | Credits: the lot created |
| `lot_allocations` | jsonb | Y | | debits: `[{"lot_id":"…","points":120}]` Σ = −points − unallocated | FIFO consumption record |
| `unallocated_points` | integer | N | 0 | ≥ 0 | Debit part not covered by lots ⇒ added to debt |
| `debt_repaid_points` | integer | N | 0 | ≥ 0 | Credit part used to repay debt |
| `earn_rule_id` | uuid | Y | | FK → loyalty_earn_rule.id | |
| `rule_type` | text | Y | | | Snapshot of rule_type |
| `source_type` | enum(order\|review\|customer\|consent\|tracked_event\|referral\|birthday\|anniversary\|social\|journey\|admin\|import\|redemption\|system\|api) | N | | | |
| `source_id` | uuid | Y | | | e.g. order id, review id, redemption id, enrollment id |
| `source_ref` | text | Y | | ≤ 200 | External ref (import row, API caller ref) |
| `order_id` | uuid | Y | | FK → sales_order.id | When order-related |
| `related_entry_id` | uuid | Y | | FK → loyalty_points_ledger.id | Reversals point at the original |
| `reason_code` | text | Y | | enum list §6 BR-F20-50 | Adjustments |
| `note` | text | Y | | ≤ 500 | Staff-visible; shopper-visible if `is_note_public` |
| `is_note_public` | boolean | N | false | | |
| `breakdown` | jsonb | Y | | §8.2 | Earn calculation explanation |
| `idempotency_key` | text | N | | ≤ 200 | Unique per env |
| `balance_after_available` | integer | N | | | Snapshot after entry |
| `balance_after_pending` | integer | N | | | |
| `actor_type`, `actor_id` | actor_ref | N | | | |
| `occurred_at` | timestamptz | N | now() | | Business time |
| `created_at` | timestamptz | N | now() | | |

Indexes: `UNIQUE (environment_id, idempotency_key)`, `(environment_id, member_id, occurred_at DESC)`, `(environment_id, order_id) WHERE order_id IS NOT NULL`, `(environment_id, entry_type, occurred_at)`, `(environment_id, earn_rule_id, occurred_at)`, `(environment_id, source_type, source_id)`.
Partitioning: monthly by `occurred_at` when > 50 M rows (optional; not required in v1).

Idempotency key formats (normative):

| Source | Key |
|---|---|
| Purchase earn | `earn:order:{order_id}:rule:{rule_id}` |
| Purchase earn reversal | `rev:order:{order_id}:{refund_id\|cancel\|return_id}:rule:{rule_id}` |
| Signup | `earn:signup:{customer_id}` |
| Newsletter | `earn:newsletter:{customer_id}` |
| First order | `earn:first_order:{customer_id}` |
| Review / photo review | `earn:review:{review_id}:{rule_id}` |
| Birthday | `earn:birthday:{customer_id}:{yyyy}` |
| Anniversary | `earn:anniv:{customer_id}:{yyyy}` |
| Social follow | `earn:social:{customer_id}:{rule_id}` |
| Custom event | `earn:event:{tracked_event_id}:{rule_id}` |
| Journey node | `jen:{enrollment_id}:{node_id}` (supplied by F19) |
| Redemption commit | `redeem:{redemption_id}` |
| Redemption reversal | `redeem_rev:{redemption_id}:{refund_id\|cancel\|expiry}` |
| Expiry | `expire:lot:{lot_id}` / `expire:inactivity:{member_id}:{yyyy-mm-dd}` |
| Referral reward | `referral:{referral_id}:{referrer\|referee}` |
| Admin | client `Idempotency-Key` or generated `adj:{uuid}` |
| Import | `import:{import_job_id}:{row}` |

### 5.9 `loyalty_points_lot` — NEW — not in registry
Purpose: remaining points per credit with own availability & expiry; enables FIFO and lot-level reversal.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `member_id` | uuid | N | | FK → loyalty_member.id | |
| `ledger_entry_id` | uuid | N | | FK → loyalty_points_ledger.id, UNIQUE | Credit that created the lot |
| `source_type` | text | N | | copy of ledger | |
| `order_id` | uuid | Y | | FK → sales_order.id | |
| `points_original` | integer | N | | > 0 | After debt repayment |
| `points_remaining` | integer | N | | 0 ≤ x ≤ points_original | |
| `points_reversed` | integer | N | 0 | | Removed by earn reversal |
| `points_expired` | integer | N | 0 | | |
| `status` | enum(pending\|available\|consumed\|expired\|reversed) | N | | | §7.3 |
| `earned_at` | timestamptz | N | | | |
| `available_at` | timestamptz | Y | | NULL = awaiting delivery anchor | |
| `expires_at` | timestamptz | Y | | NULL = never | Computed when available (fixed_lot) |
| `expiry_warnings_sent` | integer[] | N | `'{}'` | | Offsets already notified |
| `closed_at` | timestamptz | Y | | | consumed/expired/reversed |
| `updated_at` | timestamptz | N | now() | | |
| `version` | integer | N | 1 | | Optimistic lock |

Indexes: `(environment_id, member_id, status, expires_at NULLS LAST, available_at, id)` (FIFO), `(environment_id, status, available_at) WHERE status='pending'` (release job), `(environment_id, status, expires_at) WHERE status='available'` (expiry job), `(environment_id, order_id)`.

### 5.10 `loyalty_redemption`
| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `program_id` | uuid | N | | FK → loyalty_program.id | |
| `member_id` | uuid | N | | FK → loyalty_member.id | |
| `customer_id` | uuid | N | | FK → customer.id | |
| `reward_id` | uuid | Y | | FK → loyalty_reward.id | NULL for points-slider |
| `redemption_type` | enum(checkout_points\|checkout_reward\|account_voucher\|gift_card\|store_credit\|custom) | N | | | |
| `status` | enum(held\|committed\|issued\|used\|pending_fulfillment\|fulfilled\|released\|expired\|cancelled\|reversed\|partially_reversed) | N | | | §7.4 |
| `points` | integer | N | | > 0 | Points debited (or held) |
| `points_restored` | integer | N | 0 | ≥ 0 | Returned via reversal |
| `channel_id` | uuid | Y | | FK → channel.id | |
| `currency` | char(3) | Y | | | |
| `discount_amount` | numeric(19,4) | Y | | | Checkout: computed AppliedDiscount amount |
| `point_value_amount` | numeric(19,4) | Y | | | Snapshot of rate |
| `checkout_id` | uuid | Y | | FK → checkout.id | |
| `order_id` | uuid | Y | | FK → sales_order.id | |
| `voucher_code_id` | uuid | Y | | FK → voucher_code.id (fixed FK) | |
| `gift_card_id` | uuid | Y | | FK → gift_card.id | |
| `store_credit_account_id` | uuid | Y | | FK → store_credit_account.id | |
| `selected_variant_id` | uuid | Y | | FK → product_variant.id | free_product choice |
| `hold_expires_at` | timestamptz | Y | | | held only |
| `issued_expires_at` | timestamptz | Y | | | Voucher expiry |
| `ledger_entry_id` | uuid | Y | | FK → loyalty_points_ledger.id | Debit entry (set at commit/issue) |
| `idempotency_key` | text | N | | unique per env | |
| `issued_code` | text | Y | | | The personal code handed to the shopper (F20.8), for their list of redemptions without reading F13's codes |
| `fulfilled_note` | text | Y | | ≤ 1 000 | custom |
| `cancel_reason` | text | Y | | ≤ 500 | |

Indexes: `UNIQUE (environment_id, idempotency_key)`, `UNIQUE (environment_id, checkout_id, redemption_type, coalesce(reward_id,'0')) WHERE status='held'`, `(environment_id, member_id, created_at DESC)`, `(environment_id, status, hold_expires_at) WHERE status='held'`, `(environment_id, voucher_code_id)`, `(environment_id, order_id)`.

### 5.11 `referral_program`
| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `loyalty_program_id` | uuid | Y | | FK → loyalty_program.id | Required if any reward is points |
| `status` | enum(draft\|active\|paused\|archived) | N | `draft` | | |
| `referrer_reward` | jsonb | N | | schema §5.11.1 | |
| `referee_reward` | jsonb | N | | schema §5.11.1 | |
| `referee_reward_timing` | enum(on_signup\|on_qualification) | N | `on_signup` | | Welcome code issued at signup (typical) |
| `min_order_by_currency` | jsonb | Y | | `{"PLN":"100.00"}` | Referee qualifying order min (merchandise after discounts, net) |
| `require_return_window_passed` | boolean | N | true | | Qualification waits until return window ends |
| `qualification_window_days` | integer | N | 60 | 1–365 | Referee must place qualifying order within N days of referral creation |
| `new_customers_only` | boolean | N | true | | Referee must have 0 prior non-cancelled orders (any email/customer match) |
| `max_rewards_per_referrer` | integer | Y | | ≥ 1 | Per `cap_period` |
| `cap_period` | enum(month\|year\|lifetime) | Y | | | |
| `fraud_settings` | jsonb | N | default §5.11.2 | | |
| `code_prefix` | text | Y | | `[A-Z0-9]{0,6}` | |
| `code_length` | smallint | N | 8 | 6–16 | Random part, Crockford base32 |
| `allow_vanity_codes` | boolean | N | false | | Customers/admin set readable codes |
| `share_url_template` | text | N | `'{storefront_url}/?ref={code}'` | must contain `{code}` | Per channel `storefront_url` from F05 |
| `share_message` | text | Y | | ≤ 500, Liquid-lite `{{ referee_reward }}` | **[T]** |
| `allow_invites_by_email` | boolean | N | false | | Storefront `referral.invite_send` (rate-limited) |
| `terms_url` | text | Y | | | |

Indexes: `UNIQUE (environment_id) WHERE status <> 'archived'` (one active program in v1).

#### 5.11.1 Reward JSON
```json
{ "type": "points", "points": 500 }
{ "type": "voucher", "voucher_template_id": "vch_ref_welcome", "validity_days": 30,
  "value_override": { "type": "percentage", "value": "15" } }
{ "type": "store_credit", "amount_by_currency": { "PLN": "25.00", "EUR": "6.00" } }
{ "type": "none" }
```
`type=points` requires `loyalty_program_id` and member enrollment (auto-enrolls if program automatic; else reward converted per `fallback` key: `"fallback": "voucher"|"skip"`).

#### 5.11.2 `fraud_settings` default
```json
{
  "block_disposable_email": true,
  "normalize_email": true,
  "checks": { "same_address": true, "same_payment_fingerprint": true, "same_device": true, "same_ip": true, "velocity": true },
  "velocity": { "max_referrals_per_referrer_per_day": 10 },
  "weights": { "same_address": 40, "same_payment_fingerprint": 60, "same_device": 40, "same_ip": 20, "disposable_email": 30, "velocity": 20, "gift_card_only_payment": 10, "referee_email_similar": 25 },
  "hold_threshold": 40,
  "reject_threshold": 80,
  "auto_reject": false
}
```

### 5.12 `referral_code`
Purpose: one active code per customer per referral program (plus vanity).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `referral_program_id` | uuid | N | | FK → referral_program.id | |
| `customer_id` | uuid | N | | FK → customer.id | Referrer |
| `code` | citext | N | | `[A-Z0-9-]{4,32}`, unique per env | Case-insensitive |
| `is_vanity` | boolean | N | false | | |
| `status` | enum(active\|disabled) | N | `active` | | |
| `click_count` | integer | N | 0 | | |
| `signup_count` | integer | N | 0 | | Referrals created |
| `qualified_count` | integer | N | 0 | | |
| `rewarded_count` | integer | N | 0 | | |
| `last_click_at` | timestamptz | Y | | | |

Indexes: `UNIQUE (environment_id, code)`, `UNIQUE (environment_id, referral_program_id, customer_id) WHERE status='active' AND is_vanity=false`, `(environment_id, customer_id)`.
Reserved codes (rejected): profanity list, existing F13 voucher codes (cross-check `voucher_code.code`), `ADMIN`, `TEST`.

### 5.13 `referral`
| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `referral_program_id` | uuid | N | | FK → referral_program.id | |
| `referral_code_id` | uuid | N | | FK → referral_code.id | |
| `referrer_customer_id` | uuid | N | | FK → customer.id | |
| `referee_customer_id` | uuid | Y | | FK → customer.id | NULL until account/guest profile known |
| `referee_email` | citext | Y | | | Normalized form in `referee_email_normalized` |
| `referee_email_normalized` | citext | Y | | | gmail dots/plus removed |
| `referee_visitor_id` | uuid | Y | | FK → visitor.id (F19) | |
| `source` | enum(link\|code_at_signup\|code_at_checkout\|email_invite\|admin) | N | | | |
| `status` | enum(pending\|awaiting_qualification\|on_hold\|qualified\|rewarded\|rejected\|expired) | N | `pending` | | §7.5 |
| `qualifying_order_id` | uuid | Y | | FK → sales_order.id | |
| `qualifies_at` | timestamptz | Y | | | When return window passes |
| `qualified_at`, `rewarded_at`, `rejected_at` | timestamptz | Y | | | |
| `expires_at` | timestamptz | N | | created + qualification_window_days | |
| `fraud_score` | smallint | N | 0 | 0–100 | |
| `fraud_signals` | jsonb | N | `'[]'` | `[{"signal":"same_ip","weight":20,"detail":"…"}]` | |
| `review_decision` | enum(approved\|rejected) | Y | | | Manual review |
| `reviewed_by_type`, `reviewed_by_id` | actor_ref | Y | | | |
| `rejected_reason` | enum(self_referral\|existing_customer\|fraud\|order_cancelled\|order_refunded\|below_minimum\|cap_reached\|expired\|manual) | Y | | | |
| `referrer_reward_snapshot` | jsonb | Y | | | Reward config at creation |
| `referee_reward_snapshot` | jsonb | Y | | | |
| `referrer_ledger_entry_id` | uuid | Y | | FK → loyalty_points_ledger.id | |
| `referrer_voucher_code_id` | uuid | Y | | FK → voucher_code.id | |
| `referee_voucher_code_id` | uuid | Y | | FK → voucher_code.id | |
| `referee_ledger_entry_id` | uuid | Y | | FK → loyalty_points_ledger.id | |
| `referrer_store_credit_amount`, `referee_store_credit_amount` | numeric(19,4) | Y | | | + `store_credit_currency char(3)` |
| `referee_reward_issued_at` | timestamptz | Y | | | |
| `order_currency` | char(3) | Y | | | Currency of the qualifying order (F20.11): the referrer's store credit is in it |
| `referee_voucher_code` | text | Y | | | The friend's personal code, answered by `referral.apply_code` (F20.11) |
| `review_note` | text | Y | | ≤ 1 000 | Note of the staff review (F20.11) |

Indexes: `UNIQUE (environment_id, referee_customer_id) WHERE referee_customer_id IS NOT NULL AND status NOT IN ('rejected','expired')` (one live referral per referee), `UNIQUE (environment_id, referee_email_normalized) WHERE status NOT IN ('rejected','expired')`, `(environment_id, referrer_customer_id, created_at DESC)`, `(environment_id, status, qualifies_at)`, `(environment_id, status) WHERE status='on_hold'`.

### 5.14 ER diagram
```mermaid
erDiagram
  loyalty_program ||--o{ loyalty_program_channel : "economics per channel"
  loyalty_program ||--o{ loyalty_tier : has
  loyalty_program ||--o{ loyalty_earn_rule : has
  loyalty_program ||--o{ loyalty_reward : offers
  loyalty_program ||--o{ loyalty_member : enrolls
  channel ||--o{ loyalty_program_channel : ""
  customer ||--o| loyalty_member : "is"
  loyalty_tier ||--o{ loyalty_member : "current tier"
  loyalty_tier |o--o| segment : "system segment (F19)"
  loyalty_tier |o--o| promotion : "free-shipping promo (F13)"
  loyalty_member ||--o{ loyalty_tier_history : ""
  loyalty_member ||--o{ loyalty_points_ledger : ""
  loyalty_member ||--o{ loyalty_points_lot : ""
  loyalty_points_ledger ||--o| loyalty_points_lot : "credit creates"
  loyalty_earn_rule ||--o{ loyalty_points_ledger : "awarded by"
  loyalty_member ||--o{ loyalty_redemption : ""
  loyalty_reward ||--o{ loyalty_redemption : ""
  loyalty_redemption |o--o| voucher_code : "issued code (F13)"
  loyalty_redemption |o--o| checkout : "held on"
  loyalty_redemption |o--o| sales_order : "committed on"
  loyalty_redemption |o--o| loyalty_points_ledger : "debit"
  loyalty_program |o--o| referral_program : ""
  referral_program ||--o{ referral_code : ""
  customer ||--o{ referral_code : "referrer"
  referral_code ||--o{ referral : ""
  referral }o--|| customer : "referrer"
  referral }o--o| customer : "referee"
  referral }o--o| sales_order : "qualifying order"
  referral }o--o| visitor : "referee visitor (F19)"
```

## 6. Business rules & invariants

### Program & enrollment
- **BR-F20-01** At most one `loyalty_program` per environment (v1). Activation requires: ≥ 1 enabled `loyalty_program_channel`, the system purchase rule, `liability_currency` & value set; if tiers exist, exactly one active tier with `rank = 0` and `threshold_value = 0`.
- **BR-F20-02** `status = paused`: no new earn credits (events are **recorded as skipped** in a `loyalty.earn_skipped` debug log, not replayed later), no new redemptions/holds; existing held redemptions may still commit (order already placed); expiry and pending→available jobs keep running; storefront shows balances read-only. `archived` is terminal and requires all balances to be 0 (expire-all action) or explicit `force` by Owner.
- **BR-F20-03** Only registered customers (`customer.is_guest_profile = false`) can be members. `enrollment_mode = automatic` ⇒ enroll on `customer.created` (non-guest) and when a guest profile is converted (`customer.updated` with `is_guest_profile` true→false). Existing customers at activation are enrolled by a backfill job (option in wizard: `backfill_existing_customers` true/false; with `backfill_historical_orders_days` 0–365 to award retroactive purchase points as `available`).
- **BR-F20-04** `opted_out` members: balances are expired immediately (ledger `expire`, reason `opt_out`) unless `retain_balance_on_opt_out` (program private_metadata flag, default false). Re-enrollment creates the same member row back to `active` with zero balance.
- **BR-F20-05** `suspended`: no earning (earn events are skipped and logged with reason `member_suspended`; not replayed on reactivation), no redemption; pending lots continue to mature; admin can reactivate. Suspension is used for fraud.
- **BR-F20-06** Customer deletion / GDPR erasure (`customer.deleted`): member → `closed`, all remaining points expired (reason `account_closed`), held redemptions released, referral codes disabled. Ledger rows kept (financial record) with `note` nulled.

### Earning
- **BR-F20-10** Purchase points are computed once per order at `earn_trigger` time using the rules, tier and channel config **effective at order `placed_at`** (campaign windows evaluated on `placed_at`, tier = member tier at `placed_at`, rates from `loyalty_program_channel` snapshot at credit time). Breakdown stored in ledger `breakdown`.
- **BR-F20-11** Earn basis per line = line total after all line + allocated order discounts (incl. loyalty discounts), net or gross per `earn_basis_tax_mode`; excluded product kinds removed; then gift-card / store-credit tenders subtracted pro-rata across eligible lines if configured; shipping added (as a pseudo-line with no product, multiplier rules with product selectors never match it) if `earn_include_shipping`.
- **BR-F20-12** Orders from channels without an enabled program channel, draft orders with `origin = import` (unless import flag `award_points=true`), and orders with `customer_id` NULL (guest) do not earn immediately. Guest orders are re-examined by the guest claim (BR-F20-16).
- **BR-F20-13** Purchase credit status: `pending_mode = immediate` ⇒ `available`; `fixed_days` ⇒ pending, `available_at = paid_at + pending_days`; `return_window` ⇒ pending, `available_at = max(paid_at + pending_days, delivery_anchor + return_window_days)` where `delivery_anchor` = the last `order.fulfillment.delivered` time of the order, or `order.fulfilled` time + `delivery_fallback_days`; until the anchor is known `available_at = NULL`. Digital-only orders: anchor = paid_at.
- **BR-F20-14** Non-purchase rules default to `available` immediately (`pending_override = immediate`) except `first_order` (follows program pending mode for that order).
- **BR-F20-15** Each non-purchase rule awards at most once per natural key (idempotency table §5.8). `signup`, `newsletter_opt_in`, `first_order` are once per customer lifetime (guard flags on member + idempotency). `birthday`/`anniversary` once per calendar year. `social_follow` once per rule per customer. `review` once per review per rule; `review` and `photo_review` rules both fire if both match (merchant chooses: photo_review conditions typically `require_media: true` and points = extra bonus).
- **BR-F20-16** Guest earning claim: when a member is enrolled and `customer.email` is verified (F14 sets `email_verified_at`), F20 finds orders with matching email, `customer_id` linked by F14 guest→account linking, `placed_at ≥ enrolled_at − guest_claim_lookback_days`, not cancelled, not already earned (idempotency) and awards purchase points per BR-F20-10 (status computed as if earned at original time; already-elapsed pending periods ⇒ available). Requires F14 to link guest orders to the new customer (`order.customer_id` update emits `order.updated` with `customer_id` change — F20 consumes it).
- **BR-F20-17** Caps: before crediting, `cap_count_per_member` / `cap_points_per_member` over the current `cap_period` window (store timezone) are checked; awards are **truncated** to the remaining points cap (0 ⇒ skip, logged as `cap_reached`). `budget_points_total` exhausted ⇒ rule set `is_active = false`, `loyalty.earn_rule.budget_exhausted` event.
- **BR-F20-18** `max_points_per_order` caps the sum of purchase entries of one order. `max_balance` truncates any credit so `balance_available + balance_pending ≤ max_balance`.
- **BR-F20-19** Custom event rules only match F19 `tracking.event.recorded` with `is_trusted = true` (server-side secret-key ingestion) unless `conditions.event.require_trusted_source = false` (dashboard warns "client-side events can be forged").
- **BR-F20-20** Review rules fire on `review.published` (not submitted); if a review is later rejected/deleted within 30 days, the award is reversed (`earn_reversal`, reason `review_removed`).

### Reversal
- **BR-F20-25** `order.cancelled` ⇒ all purchase/first-order credits of the order reversed in full; held/committed checkout redemptions restored if `restore_points_on_order_cancel`.
- **BR-F20-26** `order.refunded` (partial/full) and `order.return.completed` ⇒ purchase credits reversed **pro-rata to the refunded earn basis** using the cumulative method (§8.4). Shipping refunds affect basis only if `earn_include_shipping`. Refund events that cover the same amounts (refund generated by a return) are deduplicated by `refund_id`.
- **BR-F20-27** Reversal order of operations: first reduce the order's own lots (pending or available) by `points_remaining`; if the lot is partially/fully consumed, the remainder is debited from other available lots FIFO; if still insufficient ⇒ `negative_balance_policy`: `allow_debt` ⇒ `points_debt += rest` (balance_available may display negative), `clamp_to_zero` ⇒ rest written off (ledger `breakdown.written_off`).
- **BR-F20-28** Debt is repaid from the next credits before they create spendable points (`debt_repaid_points`). Members with debt > 0 cannot redeem.
- **BR-F20-29** Reversals never reverse `expire` entries; an expired lot's reversal share is skipped (points already gone).

### Redemption
- **BR-F20-30** Redemption requires: program active, member `active`, channel redemption enabled, `points_debt = 0`, spendable balance (`balance_available − balance_held`) ≥ points, reward active & in window & in stock & eligible (tier, channel), per-member limit not reached.
- **BR-F20-31** Checkout points slider: `points ≥ min_redeem_points`, multiple of `redeem_step_points`, `discount = points × point_value_amount` rounded to currency minor unit (HALF_UP), `discount ≤ max_redeem_percent_of_order % × discountable_subtotal` where discountable_subtotal = subtotal after steps 1–3 and other order-level promotions/vouchers of step 4 (loyalty applied **last** within step 4). If the cap is lower than requested, points are reduced to `floor(cap / point_value / step) × step`. Only one `checkout_points` redemption per checkout (re-apply replaces).
- **BR-F20-32** Checkout rewards (`redeem_in` checkout|both): `fixed_amount_off`/`percent_off` become an order-scope AppliedDiscount; `free_shipping` a shipping-scope AppliedDiscount (step 5); `free_product` adds a gift line (`checkout_line.is_gift = true`) via F13 gift mechanics at price 0 with AppliedDiscount source=loyalty. Max 1 reward per reward_type per checkout; `checkout_points` and `checkout_reward` may combine unless reward template voucher says non-combinable.
- **BR-F20-33** Holds: `held` redemption increments `balance_held`; `hold_expires_at = checkout.expires_at` (F15 TTL) refreshed on checkout activity; expired holds released by job every 5 min. Re-pricing that lowers the cap re-quotes and reduces the hold (never increases silently).
- **BR-F20-34** Commit on `order.created` with `checkout_id`: held → committed, FIFO debit (`redeem` ledger entry) using lots available **at commit time**; if spendable balance dropped below held points (e.g. reversal in between), F15 has already completed — commit debits what is available and the remainder goes to debt (BR-F20-27); event `loyalty.redemption.shortfall` raised for staff.
- **BR-F20-35** Account redemption (`account_voucher`): debit immediately, issue F13 code (`voucher_code.issue`, `source_type = loyalty`, `source_ref = redemption id`, `expires_at = now + voucher_validity_days`, `customer_id` bound ⇒ code usable only by that customer). Status `issued`; → `used` on `voucher.code_redeemed`; → `expired` at code expiry (points restored if `refund_points_on_expiry`).
- **BR-F20-36** Gift card / store credit rewards: debit + F13 issue in one saga with idempotency; status `issued` (terminal success). Custom: debit, status `pending_fulfillment`, staff marks `fulfilled` or `cancelled` (points restored).
- **BR-F20-37** Cancelling an `issued` voucher redemption (admin) deactivates the F13 code (must be unused) and restores points into the original lots (or new lots per `restored_expired_grace_days`).
- **BR-F20-38** Reward stock: decremented at hold/issue, incremented at release/cancel. `stock_total` cannot be set below `redeemed_count` currently outstanding.
- **BR-F20-39** Loyalty discounts reduce the tax base (01 §6.3) and the earn basis of the same order.

### Tiers
- **BR-F20-40** Tier qualifying value: `points` = Σ earn credits (entry_type earn, + adjust/import if `tier_count_adjustments`) minus earn reversals, in period; `spend` = Σ earn basis of paid orders (normalized to `tier_spend_currency`) minus refunded basis; `orders` = count of paid, non-cancelled, not fully-refunded orders. Pending points count toward tier (upgrade immediately) — reversals can cause downgrade at next evaluation only (never instantly).
- **BR-F20-41** Upgrade is immediate (real-time on credit / order.paid). The member gets the **highest** non-invite-only tier whose `threshold_value ≤ qualifying_value`. `tier_valid_until` = rolling: `achieved + tier_retention_months`; calendar_year: end of the **following** calendar year; lifetime: NULL.
- **BR-F20-42** Downgrade only by the daily tier job (§8.7): when `today > tier_valid_until` and qualifying value < (retention_threshold ?? threshold) ⇒ set `tier_grace_until = today + tier_grace_days` (event-less, visible in UI/API) ; when grace passes and still not qualified ⇒ downgrade per `tier_downgrade_mode`; `never` ⇒ no downgrade. Re-qualification during grace clears grace and extends validity.
- **BR-F20-43** Manual tier assignment sets `tier_locked_until` (required, ≤ 3 years); the job never changes locked members; upgrades by qualification above the locked tier are still allowed.
- **BR-F20-44** Tier threshold/metric changes trigger an async **re-evaluation** job (`reason = program_change`), upgrades applied, downgrades respect validity & grace (members never lose tier immediately due to config change).
- **BR-F20-45** Tier changes maintain F19 tier segment membership (F19 evaluates the `loyalty` condition incrementally on `loyalty.tier_changed`) and are logged in `loyalty_tier_history`.
- **BR-F20-46** Tier free shipping: when `benefits.free_shipping.enabled`, F20 upserts an F13 system promotion (type `shipping`, 100 % off shipping, eligibility `segment_ids=[tier.segment_id]`, channels, min order, methods); disabled ⇒ promotion archived. Promotion is read-only in F13 UI ("Managed by Loyalty").
- **BR-F20-47** Early access: `loyalty.early_access_check(customer_id, variant_id, channel_id, now)` returns allowed=true if the product is in a configured collection of the member's tier (or any lower-ranked tier's config is irrelevant — rank ≥ configured tier qualifies) and `now ≥ available_for_purchase_at − hours_before`. F15 must call it when `available_for_purchase_at > now`.
- **BR-F20-48** Birthday gift benefit awards on the birthday rule run; if a birthday earn rule also exists, both fire (merchant warned in UI).

### Adjustments & audit
- **BR-F20-50** Admin adjustment requires `reason_code` ∈ {`goodwill`, `correction`, `compensation`, `promotion`, `migration`, `fraud`, `automation`, `import`, `other`}; `other` requires a note ≥ 10 chars. Absolute value ≤ 1 000 000 per call; > `adjustment_approval_threshold` (program private setting, default none) requires `loyalty:adjust_points` plus `Store admin` role. Every adjustment writes `audit_log_entry`.
- **BR-F20-51** Negative adjustments consume FIFO; may not create debt unless `allow_debt=true` input (default false ⇒ error `LOYALTY_INSUFFICIENT_POINTS`).

### Expiry
- **BR-F20-55** `fixed_lot`: `expires_at = available_at + expiry_months` (or rule override); computed when lot becomes available (pending time does not consume lifetime). `inactivity`: lots have `expires_at = NULL`; member-level expiry date = `last_activity_at + inactivity_months`; reaching it expires **all** available lots (pending lots are kept). `none`: never.
- **BR-F20-56** Expiring warnings: for each offset in `expiry_warning_days`, one `loyalty.points_expiring` per member per expiry date per offset (aggregated over lots expiring that date). Inactivity mode: warning per offset before member expiry date.
- **BR-F20-57** Expiry runs daily at 02:00 store timezone; lots expire at end of `expires_at` date (store timezone) — `expires_at` stored as end-of-day timestamp.

### Referrals
- **BR-F20-60** A customer gets a referral code lazily (first `referral.me` call or member enrollment if program active). Referrer must be a registered, non-suspended customer; if `referrer_reward.type = points` must be (or become) a loyalty member.
- **BR-F20-61** Referral creation: storefront passes `referral_code` at `customer.register` / checkout email capture / `referral.apply_code`. Rejected immediately with `REFERRAL_SELF_REFERRAL` if referrer customer = referee customer or normalized emails equal; with `REFERRAL_NOT_ELIGIBLE` if `new_customers_only` and referee has prior non-cancelled orders or an account older than the referral link click (> 1 h before first click).
- **BR-F20-62** Last-code-wins within `qualification_window_days` only until referee's first order; after a referee has a live referral, new codes are ignored (`REFERRAL_ALREADY_REFERRED`).
- **BR-F20-63** Referee reward `on_signup`: issued at referral creation (voucher bound to referee customer/email). Fraud score is computed **before** issuing; score ≥ hold_threshold ⇒ referee reward still issued (low cost, improves conversion) unless ≥ reject_threshold with `auto_reject`.
- **BR-F20-64** Qualifying order: first non-cancelled order of the referee, `placed_at ≤ expires_at`, merchandise (net, after discounts) ≥ min_order for its currency, paid (`order.paid`). If `require_return_window_passed`: `qualifies_at` = availability anchor per BR-F20-13 return_window rule; job promotes to `qualified` when `now ≥ qualifies_at` and order not fully refunded/cancelled and remaining basis ≥ min. Otherwise qualified at `order.paid`.
- **BR-F20-65** Before `qualified`, fraud score re-computed with order data (address, payment fingerprint); ≥ hold ⇒ `on_hold` (manual review queue); ≥ reject & auto_reject ⇒ `rejected`.
- **BR-F20-66** Referrer cap: on qualification, if referrer reached `max_rewards_per_referrer` in `cap_period`, referral becomes `rejected` with `cap_reached` (referee keeps reward).
- **BR-F20-67** Rewarding: referrer reward issued (points `available` immediately, idempotency `referral:{id}:referrer`), status `rewarded`. Rewards are never auto-clawed back after `rewarded`; admin can reverse manually (ledger adjust).
- **BR-F20-68** Codes: random part from Crockford base32 alphabet (no I, L, O, U), checked for uniqueness against `referral_code.code` and `voucher_code.code`. Vanity codes 4–32 chars, admin approval if `allow_vanity_codes` customer-set.

## 7. State machines

### 7.1 Program
```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active: activate (validation BR-F20-01)
  active --> paused: pause
  paused --> active: resume
  active --> archived: archive (balances = 0 or force)
  paused --> archived: archive
  archived --> [*]
```

### 7.2 Member
```mermaid
stateDiagram-v2
  [*] --> active: enroll (auto / opt-in / admin / import)
  active --> suspended: suspend (fraud, admin)
  suspended --> active: reactivate
  active --> opted_out: opt_out (shopper/admin)
  opted_out --> active: re-enroll (balance 0)
  active --> closed: customer.deleted / erasure
  suspended --> closed: customer.deleted
  opted_out --> closed: customer.deleted
  closed --> [*]
```

### 7.3 Points lot
```mermaid
stateDiagram-v2
  [*] --> pending: credit with pending period
  [*] --> available: credit immediate
  pending --> available: available_at <= now (release job) / emits loyalty.points_available
  pending --> reversed: earn reversal of whole lot
  available --> consumed: points_remaining = 0 by debits
  available --> expired: expires_at passed / inactivity / opt-out
  available --> reversed: earn reversal of all remaining
  consumed --> available: redemption reversal restores points (lot not expired)
  expired --> [*]
  reversed --> [*]
```
Partial reversal keeps the lot in its current state with reduced `points_remaining`.

### 7.4 Redemption
```mermaid
stateDiagram-v2
  [*] --> held: checkout apply (points / checkout reward)
  held --> committed: order.created (debit)
  held --> released: removed / checkout expired / hold TTL
  committed --> reversed: order.cancelled (restore all)
  committed --> partially_reversed: partial refund (pro-rata restore)
  partially_reversed --> reversed: remaining refunded
  [*] --> issued: account redeem voucher / gift card / store credit (debit)
  issued --> used: voucher.code_redeemed
  issued --> expired: code expired unused
  issued --> cancelled: admin cancel (restore)
  [*] --> pending_fulfillment: custom reward (debit)
  pending_fulfillment --> fulfilled: staff marks fulfilled
  pending_fulfillment --> cancelled: staff cancels (restore)
  released --> [*]
  used --> [*]
  fulfilled --> [*]
```

### 7.5 Referral
```mermaid
stateDiagram-v2
  [*] --> pending: code applied at signup/checkout (fraud pre-check passed)
  [*] --> rejected: self-referral / not new customer (synchronous)
  pending --> awaiting_qualification: referee first order paid & >= min
  pending --> expired: expires_at passed without order
  pending --> rejected: first order below minimum / cancelled
  awaiting_qualification --> qualified: return window passed & score < hold
  awaiting_qualification --> on_hold: score >= hold_threshold
  awaiting_qualification --> rejected: order cancelled / fully refunded / score >= reject & auto_reject / cap reached
  on_hold --> qualified: staff approve
  on_hold --> rejected: staff reject
  qualified --> rewarded: rewards issued
  qualified --> rejected: cap reached at reward time
  rewarded --> [*]
  rejected --> [*]
  expired --> [*]
```

## 8. Algorithms & computations

### 8.1 Earn basis
```
function earn_basis(order, program):
  lines = order.lines where product_type.kind not in program.earn_excluded_product_kinds and not is_gift
  for l in lines:
    amt = (program.earn_basis_tax_mode == net) ? l.total_net : l.total_gross   # after line + allocated order discounts (01 §6.1)
    l.basis = amt
  if program.earn_include_shipping:
    lines.append(pseudo_line(id="shipping", basis = tax_mode==net ? order.shipping_net : order.shipping_gross))
  tender_excl = 0
  if program.earn_exclude_gift_card_tender:   tender_excl += Σ order gift card tenders
  if program.earn_exclude_store_credit_tender: tender_excl += Σ order store credit tenders
  if tender_excl > 0:
    total = Σ l.basis
    ratio = max(0, total - min(tender_excl, total)) / total     # pro-rata
    for l in lines: l.basis = round_minor(l.basis * ratio)      # remainder to largest line (01 §6.1)
  return lines   # each with basis ≥ 0
```

### 8.2 Purchase points calculation
```
function compute_purchase_points(order, member):
  pc = program_channel(order.channel_id); if !pc or !pc.is_enabled: return []
  t  = order.placed_at
  tier = tier_of(member, at=t)
  lines = earn_basis(order, program)
  rules = active purchase rules where window contains t and conditions match order/member (channel, tier, segment
          membership at evaluation time, min_order_amount[currency] vs Σ basis)
  base_rule = system purchase rule
  # per-line rate & line multiplier
  raw = 0; breakdown.lines = []
  for l in lines:
    rate = pc.earn_points_per_unit
    per_unit_rules = rules where award_mode=per_currency_unit and scope=line and l matches products selector
    if per_unit_rules: rate = max(r.points_per_unit_override for r in per_unit_rules)
    line_mult_rules = rules where award_mode=multiplier and scope=line and l matches selector
    line_mult = max([1] + [r.multiplier for r in line_mult_rules])
    pts = l.basis * rate * line_mult
    raw += pts; breakdown.lines.append({line_id, basis, rate, line_mult, pts})
  # order-level campaign multipliers
  camp = rules where award_mode=multiplier and scope=order
  max_rules = [r.multiplier for r in camp if r.stacking=max]; mul_rules = [r.multiplier for r in camp if r.stacking=multiply]
  campaign_mult = max([1] + max_rules) * Π(mul_rules)
  campaign_mult = min(campaign_mult, 10)
  tier_mult = tier?.earn_multiplier ?? 1
  base_points = round(raw * campaign_mult * tier_mult, program.rounding_mode)
  entries = [ {rule: base_rule, points: base_points, breakdown: {...lines, campaign_mult, tier_mult, applied_rule_ids}} ]
  # fixed bonus rules (award_mode=fixed, rule_type=purchase), e.g. +100 pts for orders ≥ 500 PLN
  for r in rules where award_mode=fixed: entries.append({rule: r, points: r.points_fixed})
  # first order rule
  if member.first_order_awarded == false and order is customer's first non-cancelled order:
     for r in active first_order rules matching: entries.append({rule:r, points:r.points_fixed})
  apply caps per rule (BR-F20-17), then max_points_per_order across entries (truncate from last bonus backwards),
  then max_balance (BR-F20-18)
  return entries where points > 0
```
Example `breakdown`:
```json
{
  "currency": "PLN", "basis_total": "412.50", "earn_points_per_unit": "1.0000",
  "lines": [
    { "line_id": "orl_1", "basis": "300.00", "rate": "1.0000", "line_mult": "2.000", "points": "600.0000", "rule_ids": ["ler_winter_x2"] },
    { "line_id": "orl_2", "basis": "112.50", "rate": "1.0000", "line_mult": "1.000", "points": "112.5000" }
  ],
  "campaign_mult": "1.000", "tier": { "id": "ltr_gold", "mult": "1.500" },
  "raw": "712.5000", "rounded": 1068, "rounding_mode": "floor", "caps_applied": []
}
```

### 8.3 Crediting (shared by all credits)
```
function credit(member, points, status, available_at, expires_override, meta) -> ledger_entry:
  tx:
    if exists ledger where idempotency_key = meta.key: return it            # idempotent
    lock member row (SELECT … FOR UPDATE)
    repaid = 0
    if member.points_debt > 0 and status == available:
       repaid = min(points, member.points_debt); member.points_debt -= repaid
    # pending credits repay debt when they become available (release job)
    lot_points = points - repaid
    entry = insert ledger(entry_type=meta.type, points, credit_status=status, debt_repaid_points=repaid, ...)
    if lot_points > 0:
      lot = insert lot(points_original=lot_points, points_remaining=lot_points, status,
                       available_at, expires_at = status==available ? compute_expiry(available_at, meta.rule) : NULL)
      entry.lot_id = lot.id
    update member balances (available += lot_points if available; pending += lot_points if pending),
       lifetime_points_earned (+points for earn), last_activity_at (if activity type counts), next_expiry cache
    entry.balance_after_* = member balances
    outbox: loyalty.points_earned | loyalty.points_adjusted
  after commit: tier incremental evaluation (§8.7 upgrade path)
```

### 8.4 Pro-rata earn reversal (cumulative, drift-free)
```
function reverse_order_earn(order, trigger):   # trigger: refund_id | return_id | cancel
  for each credit entry E of order (entry_type earn, source order):
    if trigger == cancel: target_total = E.points
    else:
      orig_basis = Σ E.breakdown.lines[*].basis                # basis used at earn time
      refunded_basis = Σ over all refunds/returns so far of refunded basis for those lines
                       (per line: refunded_qty/qty × line.basis, + shipping if included and refunded)
      target_total = round_half_up(E.points × min(1, refunded_basis / orig_basis))
    already = -Σ points of earn_reversal entries with related_entry_id = E.id
    delta = target_total - already
    if delta <= 0: continue
    debit(member, delta, type=earn_reversal, related_entry_id=E.id, prefer_lot=E.lot_id,
          key="rev:order:{order.id}:{trigger}:rule:{E.earn_rule_id}")
```
Rounding for reversal targets uses ROUND_HALF_UP so that a full refund always reverses exactly `E.points`.

### 8.5 Debit with FIFO
```
function debit(member, points, type, prefer_lot=None, allow_debt, key, ...):
  tx:
    idempotency check on key
    lock member; remaining = points; allocations = []
    if prefer_lot and prefer_lot.status in (pending, available) and prefer_lot.points_remaining > 0:
       take = min(remaining, prefer_lot.points_remaining)
       prefer_lot.points_remaining -= take; prefer_lot.points_reversed += take (if type=earn_reversal)
       allocations += {lot: prefer_lot, points: take}; remaining -= take
       update status (reversed if points_remaining=0 and type=earn_reversal; consumed otherwise)
    if remaining > 0:
       for lot in member.lots where status=available and points_remaining>0
                     order by expires_at asc nulls last, available_at asc, id asc  FOR UPDATE:
          take = min(remaining, lot.points_remaining); lot.points_remaining -= take
          if lot.points_remaining == 0: lot.status = consumed, lot.closed_at = now
          allocations += {lot, take}; remaining -= take
          if remaining == 0: break
    unallocated = remaining
    if unallocated > 0:
       if type in (earn_reversal) or allow_debt: 
           if program.negative_balance_policy == allow_debt: member.points_debt += unallocated
           else: breakdown.written_off = unallocated
       else: rollback; raise LOYALTY_INSUFFICIENT_POINTS
    insert ledger(points = -points, lot_allocations=allocations, unallocated_points=unallocated)
    recompute member caches from touched lots; outbox event
```
Pending lots are never consumed by redemption debits (only by reversal of their own order via `prefer_lot`).

### 8.6 Pending release & expiry jobs
```
job release_pending (every 15 min):
  for lot where status=pending and available_at <= now (batched 1 000, SKIP LOCKED):
     lot.status = available; lot.expires_at = compute_expiry(lot.available_at, rule)
     if member.points_debt > 0: repay from lot (ledger debt_settlement entry, -0 net: records lot allocation)
     member.balance_pending -= x; member.balance_available += x
     emit loyalty.points_available {lot_id, points, expires_at}

job set_available_at (consumes order.fulfillment.delivered / order.fulfilled):
  for pending lots of order with available_at NULL: available_at = max(paid_at+pending_days, anchor+return_window_days)

job expiry_warnings (daily 01:00 store tz):
  for offset in program.expiry_warning_days:
    target_date = today + offset
    fixed_lot: group available lots where date(expires_at)=target_date and offset not in expiry_warnings_sent by member
    inactivity: members where date(last_activity_at + inactivity_months) = target_date and balance_available > 0
    for each group: emit loyalty.points_expiring {points: Σ points_remaining, expires_on: target_date, days_before: offset}
                    mark offsets sent
job expire (daily 02:00 store tz):
  fixed_lot: lots where status=available and expires_at < now → ledger expire (one entry per lot, key expire:lot:{id})
  inactivity: members where last_activity_at + inactivity_months < now → one expire entry consuming all available lots
  emit loyalty.points_expired {points, lot_ids, reason}
  update member.lifetime_points_expired, next_expiry cache
```
`compute_expiry(available_at, rule)`: `expiry_policy=fixed_lot` ⇒ end_of_day(available_at + (rule.expiry_months_override ?? program.expiry_months) months); else NULL.

### 8.7 Tier evaluation
```
function qualifying_value(member, as_of):
  period = rolling_12_months: [as_of - 12 months, as_of]; calendar_year: [jan1(year(as_of)), as_of]; lifetime: [-∞, as_of]
  points: Σ ledger.points where entry_type in (earn, earn_reversal [+ adjust, import if tier_count_adjustments])
          and occurred_at in period and rule_type not in ('referral' if excluded)  # reversals reduce
  spend:  Σ convert(order earn basis − refunded basis, tier_spend_currency, rate at paid_at) for paid orders in period
  orders: count paid orders in period not cancelled and not fully refunded

on_credit_or_order_paid(member):   # incremental upgrade
  v = qualifying_value(member, now); member.tier_qualifying_value = v
  best = highest active non-invite tier with threshold <= v
  if best.rank > member.tier.rank: change_tier(member, best, upgrade, qualification, v)

job tier_daily (03:00 store tz, batched by tier_valid_until <= today or tier_grace_until <= today):
  for member (not locked):
    v = qualifying_value(member, today)
    keep_threshold = member.tier.retention_threshold_value ?? member.tier.threshold_value
    if v >= keep_threshold:
       extend: tier_valid_until = calendar_year ? end of next year : today + retention_months; clear grace
    elif member.tier_grace_until is NULL and tier_grace_days > 0:
       member.tier_grace_until = today + tier_grace_days   # emits loyalty.tier_grace_started (optional event)
    elif today > member.tier_grace_until or tier_grace_days == 0:
       target = mode == one_level ? tier(rank-1) : highest tier with threshold <= v
       if mode != never: change_tier(member, target, downgrade, grace_expired, v)
job calendar_year_reset (Jan 1 03:00): members whose qualification period ended → same procedure with period = previous year

change_tier(member, tier, direction, reason, v):
  insert loyalty_tier_history; update member tier fields (achieved_at, valid_until, grace null)
  emit loyalty.tier_changed; if direction=upgrade and tier.benefits.signup_bonus_on_reach: credit(points, key "tier_bonus:{member}:{tier}")
```

### 8.8 Account reward redemption saga
```
function redeem_reward(customer, reward_id, channel_id, idem_key, selected_variant_id?):
  validate BR-F20-30; reward.redeem_in in (account, both)
  r = insert redemption(status=issuing (internal), points=reward.points_cost, idempotency_key)
  debit(member, points, type=redeem, key="redeem:{r.id}")
  switch reward.reward_type:
    fixed_amount_off|percent_off|free_shipping|free_product:
       tpl = reward.voucher_template_id ?? ensure_template(reward)   # F13 template voucher "Loyalty: <reward name>", single-use per code
       res = F13.voucher_code.issue{voucher_id: tpl, customer_id, expires_at: now+validity, prefix: "LOY",
                                    value_override (from reward value_by_currency[channel currency] / percent), min_spend_override,
                                    source_type: loyalty, source_ref: r.id, idempotency_key: "lrd:"+r.id}
       r.voucher_code_id = res.voucher_code_id; r.status = issued
    gift_card: F13.gift_card.issue{amount: value_by_currency[cur], currency, customer_id, source: loyalty, idempotency_key}
    store_credit: F13.store_credit.credit{customer_id, currency, amount, reason: "loyalty_reward", source: loyalty, idempotency_key}
    custom: r.status = pending_fulfillment; notify staff (F25 staff_notification)
  on F13 failure (after retries 3× exp backoff): compensate → redeem_reversal (restore lots), r.status = cancelled, error LOYALTY_REWARD_ISSUE_FAILED
  emit loyalty.points_redeemed
```
`ensure_template(reward)` creates (once) an F13 voucher with `is_template=true`, type matching reward, applicability from reward (free_product: gift variant(s)), `usage_limit_per_code=1`, `apply_once_per_customer=true`, and stores it in `voucher_template_id`.

### 8.9 Checkout quote & hold
```
function checkout_quote(checkout):
  member, pc = lookup(checkout.customer_id, checkout.channel_id)
  if no member/pc/disabled: return {eligible:false, reason}
  spendable = member.balance_available - member.balance_held + (held points of this checkout)
  discountable = checkout.subtotal_after_steps_1_to_4_excluding_loyalty     # provided by F15
  max_by_pct = discountable × pc.max_redeem_percent_of_order / 100
  max_points_by_pct = floor(max_by_pct / pc.point_value_amount)
  max_points = floor(min(spendable, max_points_by_pct) / step) × step
  min_points = pc.min_redeem_points
  eligible = max_points >= max(min_points, step) and member.points_debt == 0 and discountable >= pc.min_order_amount_for_redeem
  return {eligible, min_points, max_points, step, point_value, currency, applied_points (current hold), rewards_applicable[]}

function checkout_points_apply(checkout, points, idem):
  q = checkout_quote(checkout); validate points in [min,max] and points % step == 0 (else LOYALTY_REDEMPTION_LIMIT)
  upsert held redemption for (checkout, checkout_points): points, discount_amount = round_half_up(points × point_value), hold_expires_at
  member.balance_held recomputed
  return AppliedDiscount{scope: order, source: loyalty, source_id: redemption.id, name: "{{points}} {{points_name}}",
                         value_type: fixed, value: discount_amount, amount: discount_amount, currency}
```
F15 recalculation: on every price recalculation F15 calls `loyalty.checkout_requote(checkout)`; if the new max is lower than the held points, F20 lowers the hold to max and returns the updated discount (and a checkout warning `LOYALTY_POINTS_REDUCED`).

### 8.10 Checkout redemption reversal on refund
```
on order.refunded(order, refund):
  for committed redemption R of order (checkout_points | checkout_reward fixed/percent):
     loyalty_alloc = Σ allocations of AppliedDiscount source_id=R.id on lines
     refunded_alloc = Σ over refunded lines (refunded_qty/qty × line allocation)
     target_restore = round_half_up(R.points × refunded_alloc / loyalty_alloc)
     delta = target_restore - R.points_restored
     if delta > 0 and program.restore_points_on_refund:
        restore(R, delta)  # credit back into original lots per R.ledger.lot_allocations (proportionally, oldest-expiry last),
                           # expired lots → new lot expiring in restored_expired_grace_days (0 = forfeited)
        R.status = (R.points_restored == R.points) ? reversed : partially_reversed
```
`free_shipping`/`free_product` checkout rewards: restored in full only on full cancellation / full refund of the order.

### 8.11 Referral fraud scoring
```
function fraud_score(referral, context):   # context: referee customer, optional order
  s = 0; signals = []
  ref = referrer customer; ree = referee
  if ref.id == ree.id or norm_email(ref.email) == norm_email(referral.referee_email): REJECT self_referral
  if disposable_domain(referral.referee_email) and settings.block_disposable_email: add(disposable_email)
  if levenshtein(local_part(ref.email), local_part(ree.email)) <= 2 and same domain: add(referee_email_similar)
  a = F19.person.identity_signals(ref), b = F19.person.identity_signals(ree or referee_visitor)
  if a.ip_hashes ∩ b.ip_hashes: add(same_ip)
  if a.device_fingerprint_hashes ∩ b.device_fingerprint_hashes: add(same_device)
  if order: 
     if address_hash(order.shipping_address) in {address_hash(x) for x in ref addresses + ref order addresses (last 24 months)}: add(same_address)
     if payment_fingerprints(order) ∩ payment_fingerprints(ref customer_payment_method + ref transactions): add(same_payment_fingerprint)
     if order paid 100 % by gift card/store credit: add(gift_card_only_payment)
  if count(referrals by referrer in last 24 h) > settings.velocity.max_referrals_per_referrer_per_day: add(velocity)
  s = min(100, Σ weights of signals)
  return (s, signals)
address_hash = sha256(lower(strip_accents(street_address_1 + street_address_2)) + postal_code + country)  # whitespace/punctuation removed
norm_email: lowercase; for gmail.com/googlemail.com remove dots and "+tag"; for all domains remove "+tag"
```

### 8.12 Referral qualification job
```
on order.paid(order):
  R = live referral where referee_customer_id = order.customer_id (or referee_email_normalized = norm(order.email)) and status = pending
  if !R: return
  if order is not referee's first non-cancelled order: R → rejected(existing_customer); return
  if order.placed_at > R.expires_at: R → expired; return
  if merchandise_net_after_discounts(order) < R.min_order[currency]: R → rejected(below_minimum); return
  R.qualifying_order_id = order.id
  R.qualifies_at = require_return_window_passed ? availability_anchor(order) (resolved when delivered) : now
  (score, signals) = fraud_score(R, order); persist
  if score >= reject_threshold and auto_reject: R → rejected(fraud)
  elif score >= hold_threshold: R → on_hold
  else: R → awaiting_qualification
job referral_qualify (hourly):
  for R in awaiting_qualification where qualifies_at <= now:
     if order cancelled or fully refunded or remaining basis < min: R → rejected(order_refunded); continue
     if referrer cap reached: R → rejected(cap_reached); continue
     R → qualified (emit referral.qualified); issue_rewards(R) → rewarded (emit referral.rewarded per party)
on staff approve (on_hold): if qualifies_at <= now → qualified → rewarded; else → awaiting_qualification (review_decision=approved skips re-hold)
```

### 8.13 Liability & breakage
```
outstanding_points(as_of) = Σ ledger.points where occurred_at <= as_of and entry_type <> debt_settlement
                            + written-off points up to as_of                    # = available + pending − debt (F20.13)
liability(as_of)          = outstanding_points × program.liability_point_value_amount (liability_currency)
expected_liability        = liability × (1 − expected_breakage_percent/100)
per-channel view          = Σ over members' outstanding split by member's last order channel × that channel's point_value_amount
breakage_rate(period)     = expired_points(period) / (expired_points(period) + redeemed_points(period))   # redeemed excl. reversed
redemption_rate(period)   = redeemed_points / earned_points
cost_of_program(period)   = Σ loyalty AppliedDiscount amounts + Σ issued voucher values used + gift card/store credit issued value
```

## 9. API

Conventions per 01 §11 (cursor pagination, `expected_version`, `Idempotency-Key`, error shape). All writes emit audit entries. MCP tool name = op name with `_`.

### 9.1 Error codes (domain)

| Code | When |
|---|---|
| `LOYALTY_PROGRAM_INACTIVE` | Program not active (draft/paused/archived) for the operation |
| `LOYALTY_NOT_MEMBER` | Customer not enrolled and program enrollment is opt_in (or member closed) |
| `LOYALTY_MEMBER_SUSPENDED` | Member suspended / opted out |
| `LOYALTY_INSUFFICIENT_POINTS` | Spendable balance < requested points, or debt > 0 |
| `LOYALTY_REWARD_UNAVAILABLE` | Reward inactive, out of window, out of stock, wrong channel, tier not eligible |
| `LOYALTY_REDEMPTION_LIMIT` | Below min / not step multiple / above max % / per-member limit |
| `LOYALTY_REWARD_ISSUE_FAILED` | F13 issuance failed after retries (points restored) |
| `LOYALTY_CHANNEL_DISABLED` | Channel not enabled in program |
| `LOYALTY_TIER_INVALID` | Threshold ordering, rank conflicts, base tier missing |
| `LOYALTY_RULE_INVALID` | Rule config inconsistent (e.g. multiplier without scope) |
| `LOYALTY_PROGRAM_EXISTS` | Second program create |
| `LOYALTY_REDEMPTION_STATE` | Cancel/fulfil illegal in current state (subtype of STATE_TRANSITION) |
| `REFERRAL_CODE_INVALID` | Unknown/disabled code |
| `REFERRAL_SELF_REFERRAL` | Referrer = referee (id/email) |
| `REFERRAL_NOT_ELIGIBLE` | Referee not a new customer |
| `REFERRAL_ALREADY_REFERRED` | Referee already has a live referral |
| `REFERRAL_PROGRAM_INACTIVE` | |
| `REFERRAL_CODE_TAKEN` | Vanity code collision / reserved |
| `REFERRAL_INVITE_LIMIT` | More invitations than are left today or in 30 days |
| `REFERRAL_INVITE_LIMIT` | Email invites rate limit |

### 9.2 Admin operations — program & configuration

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `loyalty.program.get` | — | Program + channels + counts | `loyalty:read` | | NOT_FOUND |
| `loyalty.program.create` | name, points_name(s), enrollment_mode, earn/pending/expiry/tier settings, liability, channels[] | Program (draft) + system purchase rule | `loyalty:write` | `loyalty.program.created` | LOYALTY_PROGRAM_EXISTS, INVALID |
| `loyalty.program.update` | any program field, expected_version | Program | `loyalty:write` | `loyalty.program.updated` (changes) | CONFLICT, INVALID |
| `loyalty.program.activate` | backfill_existing_customers bool, backfill_historical_orders_days int | Program + backfill job id | `loyalty:write` | `loyalty.program.activated` | INVALID (BR-F20-01 list in details) |
| `loyalty.program.pause` / `.resume` | reason | Program | `loyalty:write` | `loyalty.program.paused/resumed` | STATE_TRANSITION |
| `loyalty.program.archive` | force bool | Program | `loyalty:write` + Owner for force | `loyalty.program.archived` | DEPENDENCY (balances) |
| `loyalty.program_channel.upsert` | channel_id, earn_points_per_unit, point_value_amount, min_redeem_points, redeem_step_points, max_redeem_percent_of_order, min_order_amount_for_redeem, is_enabled, is_redemption_enabled | Row | `loyalty:write` | `loyalty.program.updated` | INVALID |
| `loyalty.program_channel.delete` | channel_id | ok | `loyalty:write` | | DEPENDENCY (held redemptions) |
| `loyalty.program.simulate` | changes (partial program/channel/rules), sample: last_n_days (≤ 365) | `{ orders_evaluated, points_issued_current, points_issued_proposed, est_cost_current, est_cost_proposed, tier_distribution_current/proposed }` | `loyalty:read` | | read-only; async if > 50 k orders (returns job id) |
| `loyalty.earn_rule.list` | filter {rule_type, is_active, active_at}, sort priority | Connection | `loyalty:read` | | |
| `loyalty.earn_rule.create/update` | fields §5.6 | Rule | `loyalty:write` | `loyalty.earn_rule.created/updated` | LOYALTY_RULE_INVALID |
| `loyalty.earn_rule.delete` | id | ok (soft: is_active=false if awards exist; hard otherwise) | `loyalty:write` | | DEPENDENCY for system rule |
| `loyalty.earn_rule.preview` | rule (unsaved) + order_id or checkout_id | Points breakdown | `loyalty:read` | | |
| `loyalty.tier.list/get` | | Tiers with member counts | `loyalty:read` | | |
| `loyalty.tier.create/update` | fields §5.3 | Tier (creates F19 system segment; F13 promo if free shipping) | `loyalty:write` | `loyalty.tier.created/updated` | LOYALTY_TIER_INVALID |
| `loyalty.tier.archive` | id, move_members_to_tier_id | Re-evaluation job | `loyalty:write` | `loyalty.tier.archived` | DEPENDENCY |
| `loyalty.tier.reevaluate` | tier_ids? | Job | `loyalty:write` | | |
| `loyalty.reward.list/get` | filter status, type, tier | Connection | `loyalty:read` | | |
| `loyalty.reward.create/update` | §5.7 | Reward | `loyalty:write` | `loyalty.reward.created/updated` | INVALID |
| `loyalty.reward.archive` | id | Reward | `loyalty:write` | | |
| `loyalty.reward.reorder` | ids[] | ok | `loyalty:write` | | |

### 9.3 Admin operations — members, ledger, redemptions

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `loyalty.member.list` | filter {status, tier_ids, balance_available {gte,lte}, lifetime_points range, points_expiring_within_days, enrolled_at range, last_activity_at range, has_debt, search (name/email)}, sort (balance_available, lifetime_points_earned, enrolled_at, last_activity_at) | Connection of members (+ customer name/email) | `loyalty:read` + `customers:read` | | |
| `loyalty.member.get` | id or customer_id | Member + summary + tier progress | `loyalty:read` | | NOT_FOUND |
| `loyalty.member.get_summary` (internal + admin) | customer_id | Summary object §9.6 | `loyalty:read` | | LOYALTY_NOT_MEMBER |
| `loyalty.member.enroll` | customer_id, source | Member | `loyalty:write` | `loyalty.member.enrolled` | INVALID (guest) |
| `loyalty.member.suspend` | id, reason | Member | `loyalty:write` | `loyalty.member.suspended` | STATE_TRANSITION |
| `loyalty.member.reactivate` | id | Member | `loyalty:write` | `loyalty.member.reactivated` | |
| `loyalty.member.opt_out` | id, expire_balance bool (default per program) | Member | `loyalty:write` | `loyalty.member.opted_out`, `loyalty.points_expired` | |
| `loyalty.member.set_tier` | id, tier_id, locked_until (date ≤ 3 y), note | Member | `loyalty:write` | `loyalty.tier_changed` (reason manual) | LOYALTY_TIER_INVALID |
| `loyalty.member.recalculate` | id | Member (caches rebuilt from lots/ledger) | `loyalty:write` | | |
| `loyalty.points_adjust` | customer_id, points (≠0), reason_code, note, is_note_public, available_immediately (true), expires_in_days?, allow_debt (false), idempotency_key, source_type (admin\|journey\|api\|import), source_id | `{ ledger_entry_id, balance_after{available,pending,held} }` | `loyalty:adjust_points` | `loyalty.points_adjusted` | LOYALTY_NOT_MEMBER, LOYALTY_INSUFFICIENT_POINTS, INVALID |
| `loyalty.points_adjust_bulk` | items[≤100] same shape | results[] | `loyalty:adjust_points` | per item | per item |
| `loyalty.ledger.list` | filter {member_id, customer_id, entry_type[], source_type, order_id, earn_rule_id, occurred_at range} | Connection | `loyalty:read` | | |
| `loyalty.lot.list` | member_id, status[] | Lots | `loyalty:read` | | |
| `loyalty.redemption.list/get` | filter {member, status, type, reward_id, created range} | Connection | `loyalty:read` | | |
| `loyalty.redemption.create_for_member` | customer_id, reward_id, channel_id, waive_points bool | Redemption | `loyalty:adjust_points` | `loyalty.points_redeemed` | as storefront |
| `loyalty.redemption.cancel` | id, reason, restore_points (default true) | Redemption | `loyalty:adjust_points` | `loyalty.redemption.cancelled`, `loyalty.points_adjusted` | LOYALTY_REDEMPTION_STATE (code used) |
| `loyalty.redemption.mark_fulfilled` | id, note | Redemption | `loyalty:write` | `loyalty.redemption.fulfilled` | LOYALTY_REDEMPTION_STATE |
| `loyalty.report.liability` | as_of (date), group_by (none\|channel\|tier) | `{ outstanding_points, pending_points, available_points, debt_points, liability{amount,currency}, expected_liability, by_group[] }` | `loyalty:read` + `analytics:read` | | |
| `loyalty.report.breakdown` | period, granularity (day\|week\|month) | Series: earned (by rule_type), redeemed (by reward type), expired, reversed, adjusted, breakage_rate, redemption_rate, members_enrolled, active_members | `loyalty:read` | | |
| `loyalty.report.tier_distribution` | as_of | per tier counts, movement matrix last 30/90 days | `loyalty:read` | | |
| `loyalty.export` | entity (members\|ledger\|redemptions\|referrals), filter, format | F23 `export_job` | `loyalty:export` | | |
| `loyalty.import` | F23 file + mapping, mode (`set_balance`\|`add_points`), award_tier (bool), expire_at_default | F23 `import_job` | `loyalty:adjust_points` + `imports:run` | per row `loyalty.points_adjusted` (suppressed webhook fan-out flag `bulk=true`) | row errors |

Import columns (F23 mapping): `customer_email` or `customer_id`/`customer_external_reference` (required), `points` (int, required), `expires_on` (date, optional), `tier` (tier name or id, optional), `tier_locked_until` (optional), `lifetime_points` (optional, sets `lifetime_points_earned` baseline via ledger `import` entry with `breakdown.lifetime_baseline`), `note`. Mode `set_balance` computes delta vs current available. Idempotency key `import:{job_id}:{row}`. Missing customers ⇒ row error `NOT_FOUND` (option `create_customers=true` delegates to F14 import).

### 9.4 Admin operations — referrals

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `referral.program.get/create/update` | §5.11 | Program | `loyalty:read` / `loyalty:write` | `referral.program.updated` | INVALID |
| `referral.program.activate/pause` | | Program | `loyalty:write` | | STATE_TRANSITION |
| `referral.list` | filter {status[], referrer_customer_id, referee, fraud_score gte, created range, source}, sort created_at/fraud_score | Connection | `loyalty:read` | | |
| `referral.get` | id | Referral + signals + order summary + timeline | `loyalty:read` | | |
| `referral.approve` | id, note | Referral | `loyalty:manage_referrals` | `referral.qualified`, `referral.rewarded` | STATE_TRANSITION |
| `referral.reject` | id, reason, note, revoke_referee_voucher bool | Referral | `loyalty:manage_referrals` | `referral.rejected` | STATE_TRANSITION |
| `referral.create_manual` | referrer_customer_id, referee_customer_id, skip_fraud bool | Referral | `loyalty:manage_referrals` | `referral.created` | REFERRAL_* |
| `referral_code.list` | customer_id?, search | Codes | `loyalty:read` | | |
| `referral_code.regenerate` | customer_id | new code (old disabled) | `loyalty:write` | | |
| `referral_code.set_vanity` | customer_id, code | Code | `loyalty:write` | | REFERRAL_CODE_TAKEN |
| `referral_code.disable` | code | Code | `loyalty:manage_referrals` | | |

### 9.5 Internal (service-to-service) operations
Not exposed on public APIs; callable by owning modules with system actor.

| Operation | Caller | Input → Output | Notes |
|---|---|---|---|
| `loyalty.points_adjust` | F19 journey node, F23 | as §9.3; `idempotency_key = "jen:{enrollment_id}:{node_id}"` for F19 | Not member + program automatic ⇒ auto-enroll (`enrollment_source = journey`); else `LOYALTY_NOT_MEMBER` |
| `loyalty.member.get_summary` | F19 Liquid, F19 segments preview, storefront | customer_id → summary §9.6 | Cached 60 s per member, invalidated on member change |
| `loyalty.checkout_quote` | F15 | checkout snapshot {checkout_id, customer_id, channel_id, currency, discountable_subtotal, lines[]} → quote §8.9 | p95 < 50 ms |
| `loyalty.checkout_hold` / `checkout_release` | F15 | apply/remove (points or reward) → AppliedDiscount[] | |
| `loyalty.checkout_requote` | F15 on every recalculation | checkout snapshot → updated AppliedDiscount[] + warnings | Never increases held points |
| `loyalty.checkout_commit` | F15/F18 on order.created (also consumed as event; idempotent) | checkout_id, order_id → redemptions | |
| `loyalty.early_access_check` | F15 add-to-cart / F07 storefront availability | {customer_id, variant_id, channel_id, at} → {allowed, tier_id?, opens_at} | p95 < 20 ms (cached collection membership) |
| `loyalty.tier_benefits` | F15/F17 | customer_id → {tier, free_shipping_eligible, early_access_collections[]} | |

F20 → other modules (outbound internal calls it relies on, assumptions to be honored):

| Target | Operation | Shape |
|---|---|---|
| F13 | `voucher_code.issue` | `{voucher_id (template), customer_id?, email?, expires_at?, prefix?, value_override?, min_spend_override?, source_type: loyalty\|referral\|journey, source_ref, idempotency_key}` → `{voucher_code_id, code, expires_at}` |
| F13 | `voucher_code.deactivate` | `{voucher_code_id, reason}` (must be unused) |
| F13 | `gift_card.issue` | `{amount, currency, customer_id, source: loyalty, idempotency_key}` → `{gift_card_id, code}` |
| F13 | `store_credit.credit` | `{customer_id, currency, amount, reason, source, idempotency_key}` → `{store_credit_account_id, transaction_id}` |
| F13 | `promotion.upsert_system` | `{key: "loyalty_tier_free_shipping:{tier_id}", type: shipping, reward 100 %, eligibility.segment_ids, channel_ids, min_order, shipping_method_ids, managed_by: "loyalty"}` → `{promotion_id}` |
| F19 | `segment.create_system` | `{key: "loyalty_tier:{tier_id}", name: "Loyalty tier: <name>", definition: {"op":"and","conditions":[{"type":"loyalty","field":"tier_id","operator":"in","value":["ltr_…"]}]}}` → `{segment_id}`; `segment.archive_system` on tier archive |
| F19 | `person.identity_signals` | `{customer_id \| visitor_id}` → `{ip_hashes[], device_fingerprint_hashes[], user_agent_hashes[]}` (last 30 days) |
| F19 | `tracking.event.record` | Storefront click events `referral_link_clicked` `{code}` recorded into person timeline |
| F25 | `staff_notification.create` | custom reward pending, referral on hold, redemption shortfall |

### 9.6 Storefront operations
Authenticated = customer access token required. All amounts in channel currency.

| Operation | Auth | Input | Output | Errors |
|---|---|---|---|---|
| `loyalty.program.get` | publishable | channel, locale | `{name, points_name, points_name_singular, enrollment_mode, earn_rate {points_per_unit, currency}, point_value, ways_to_earn[{rule_id, name, description, rule_type, points or multiplier, cta}], tiers[{id,name,rank,threshold,metric,benefits(public), color, icon_url}], rewards[{id,name,description,type,points_cost,value,image_url,min_tier}], terms_url, description}` | LOYALTY_PROGRAM_INACTIVE |
| `loyalty.member.me` | customer | channel | Summary (below) | LOYALTY_NOT_MEMBER |
| `loyalty.member.enroll` | customer | accept_terms (true required), marketing_consent? (forwarded to F19 if given) | Summary | LOYALTY_PROGRAM_INACTIVE |
| `loyalty.member.opt_out` | customer | confirm=true | ok | |
| `loyalty.ledger.list_mine` | customer | first/after, filter entry_type | `[{id, occurred_at, entry_type, points, status, description (localized from rule/reward/reason), order_number?, expires_at?, available_at?}]` | |
| `loyalty.rewards.list_mine` | customer | channel | rewards[] with `{affordable, points_missing, eligible, ineligible_reason, remaining_limit}` | |
| `loyalty.reward.redeem` | customer | reward_id, channel, selected_variant_id?, Idempotency-Key | `{redemption_id, status, points, voucher_code?{code, expires_at}, gift_card_code?, balance_after}` | LOYALTY_* |
| `loyalty.redemptions.list_mine` | customer | | `[{id, reward_name, points, status, code?, expires_at?, created_at}]` | |
| `checkout.loyalty_quote` | checkout token (+ customer) | checkout_id | quote §8.9 | |
| `checkout.loyalty_points_apply` | customer | checkout_id, points | Checkout (with discount) | LOYALTY_INSUFFICIENT_POINTS, LOYALTY_REDEMPTION_LIMIT |
| `checkout.loyalty_points_remove` | customer | checkout_id | Checkout | |
| `checkout.loyalty_reward_apply` | customer | checkout_id, reward_id, selected_variant_id? | Checkout | LOYALTY_REWARD_UNAVAILABLE |
| `checkout.loyalty_reward_remove` | customer | checkout_id, reward_id | Checkout | |
| `loyalty.social_follow.claim` | customer | rule_id | `{ledger_entry_id?, points}` (honour system, once) | LOYALTY_RULE_INVALID |
| `referral.me` | customer | channel | `{code, share_url, share_message, referee_reward_description, referrer_reward_description, stats{clicks, signups, qualified, rewarded, points_earned}, referrals[{masked_email, status, created_at}]}` | REFERRAL_PROGRAM_INACTIVE |
| `referral.validate_code` | publishable | code | `{valid, referrer_first_name (initial only), referee_reward_description}` | REFERRAL_CODE_INVALID |
| `referral.track_click` | publishable | code, anonymous_id, landing_url | ok (increments click_count; records F19 tracked event `referral_link_clicked`) | rate-limited 60/min/IP; invalid codes accepted silently (no enumeration) |
| `referral.apply_code` | customer or checkout token | code, checkout_id? | `{referral_id, status, referee_voucher_code?}` | REFERRAL_* |
| `referral.invite_send` | customer | emails[≤5], message? | ok | REFERRAL_INVITE_LIMIT (10/day/customer, 50/month) |

Registration integration: F14 `customer.register` accepts optional `referral_code`; F14 forwards to `referral.apply_code` after creating the customer (assumption for F14).

Summary object (`loyalty.member.me` / `get_summary`):
```json
{
  "program": { "points_name": "Stars", "points_name_singular": "Star" },
  "status": "active",
  "balance_available": 1240, "balance_pending": 310, "balance_held": 0, "points_debt": 0,
  "lifetime_points": 5810,
  "balance_value": { "amount": "62.00", "currency": "PLN" },
  "tier": { "id": "ltr_silver", "name": "Silver", "rank": 1, "valid_until": "2027-09-30", "grace_until": null },
  "next_tier": { "id": "ltr_gold", "name": "Gold", "metric": "points", "threshold": 3000, "remaining": 1190, "progress_percent": 60.33 },
  "points_expiring_next": { "points": 200, "expires_on": "2027-01-31" },
  "pending_schedule": [ { "points": 310, "available_on": "2026-12-20", "order_number": "1042" } ],
  "referral": { "code": "ANNA7KQ2", "url": "https://shop.example.pl/?ref=ANNA7KQ2" },
  "rewards_available": [ { "id": "lrw_20pln", "name": "20 PLN off", "points_cost": 400 } ],
  "earn_preview": { "review_points": 50, "photo_review_points": 100, "birthday_points": 200, "referral_points": 500 }
}
```
`balance_value` = spendable × point_value of requested channel (default: member's last order channel). `next_tier.metric = spend` ⇒ threshold/remaining as money strings with `currency`. `earn_preview` reads active rules (`review`, `photo_review` bonus summed with review if both apply, `birthday`, referral program referrer points or 0).

### 9.7 MCP specifics
- All admin ops exposed; `loyalty_points_adjust`, `loyalty_redemption_cancel`, `loyalty_program_archive`, `referral_reject`, `loyalty_member_opt_out` annotated `destructiveHint`.
- Composite tools: `loyalty_program_simulate` (read-only), `loyalty_member_explain_balance` (returns lots, pending schedule and last 20 ledger entries with human descriptions), `loyalty_setup_from_template` (inputs: template `simple_points|tiered_club|vip_spend`, currency, target_return_percent → creates draft program, channels, 3 tiers, 4 rewards, standard earn rules; never activates).
- MCP adjustments > 10 000 points require `confirm: true` argument echo (prevents runaway agents).

## 10. Events

### 10.1 Emitted
Envelope per 01 §9. `subject` = member unless stated.

| Event | Trigger | Payload `data` |
|---|---|---|
| `loyalty.program.created/updated/activated/paused/resumed/archived` | Program ops | Program snapshot (+changes) |
| `loyalty.member.enrolled` | Enrollment | `{member_id, customer_id, source, tier{id,name,rank}, enrolled_at}` |
| `loyalty.member.suspended/reactivated/opted_out/closed` | Status change | `{member_id, customer_id, reason}` |
| `loyalty.points_earned` | Any earn credit | `{member_id, customer_id, ledger_entry_id, points, status: pending\|available, earn_rule_id, rule_type, source_type, source_id, order_id?, available_at, expires_at?, breakdown_summary{basis, currency, multipliers[]}, balance_after{available, pending}}` |
| `loyalty.points_available` | Lot pending→available | `{member_id, customer_id, lot_id, ledger_entry_id, points, expires_at, order_id?, balance_after{available,pending}}` |
| `loyalty.points_redeemed` | Redemption commit/issue | `{member_id, customer_id, redemption_id, reward_id?, reward_type?, redemption_type, points, discount_amount?{amount,currency}, voucher_code_id?, voucher_code? (code string; omitted from webhooks unless endpoint has loyalty:read), checkout_id?, order_id?, balance_after{available,pending,held}}` |
| `loyalty.points_reversed` | earn_reversal or redeem_reversal | `{member_id, customer_id, ledger_entry_id, related_entry_id, points (positive magnitude), direction: earn_reversed\|redemption_restored, reason: order_cancelled\|order_refunded\|return_completed\|review_removed\|redemption_cancelled\|voucher_expired, order_id?, refund_id?, debt_after, balance_after}` |
| `loyalty.points_adjusted` | Admin/API/journey/import adjustment | `{member_id, customer_id, ledger_entry_id, points (signed), reason_code, note_public?, source_type, source_id, actor, balance_after}` |
| `loyalty.points_expiring` | Warning job | `{member_id, customer_id, points, expires_on, days_before, balance_available, balance_value{amount,currency}}` |
| `loyalty.points_expired` | Expiry job / opt-out / close | `{member_id, customer_id, points, reason: lot_expiry\|inactivity\|opt_out\|account_closed\|program_archived, lot_ids[], balance_after}` |
| `loyalty.tier_changed` | change_tier | `{member_id, customer_id, old_tier{id,name,rank}\|null, new_tier{id,name,rank}, direction: upgrade\|downgrade\|initial, reason: qualification\|grace_expired\|manual\|program_change, qualifying_value, metric, period_end, valid_until, benefits(new tier public)}` |
| `loyalty.tier_grace_started` | Daily job | `{member_id, customer_id, tier{…}, grace_until, qualifying_value, required_value}` |
| `loyalty.redemption.cancelled/fulfilled/expired` | Redemption state | `{redemption_id, member_id, customer_id, reward_id, points, points_restored}` |
| `loyalty.redemption.shortfall` | BR-F20-34 | `{redemption_id, order_id, points_short}` |
| `loyalty.earn_rule.budget_exhausted` | BR-F20-17 | `{earn_rule_id, budget_points_total}` |
| `referral.created` | Referral row created | `{referral_id, referrer_customer_id, referee_customer_id?, referee_email_masked, source, code, fraud_score}` |
| `referral.qualified` | → qualified | `{referral_id, referrer_customer_id, referee_customer_id, order_id}` |
| `referral.rewarded` | per party reward issued | `{referral_id, party: referrer\|referee, customer_id, reward_type: points\|voucher\|store_credit, points?, voucher_code_id?, store_credit_amount?{amount,currency}}` |
| `referral.rejected` | → rejected | `{referral_id, referrer_customer_id, referee_customer_id?, reason, fraud_score, fraud_signals[]}` |
| `referral.on_hold` | → on_hold | `{referral_id, fraud_score, fraud_signals[]}` |
| `referral.expired` | → expired | `{referral_id}` |

Example `loyalty.points_earned`:
```json
{
  "id": "evt_01JE…", "type": "loyalty.points_earned", "schema_version": 1,
  "occurred_at": "2026-12-02T10:16:02Z",
  "subject": { "type": "loyalty_member", "id": "lmb_7Hq…" },
  "actor": { "type": "system", "id": null },
  "causation_id": "evt_order_paid_…",
  "data": {
    "member_id": "lmb_7Hq…", "customer_id": "cus_2Wd…", "ledger_entry_id": "lle_9kP…",
    "points": 1068, "status": "pending", "earn_rule_id": "ler_base", "rule_type": "purchase",
    "source_type": "order", "source_id": "ord_4Lm…", "order_id": "ord_4Lm…",
    "available_at": null, "expires_at": null,
    "breakdown_summary": { "basis": "412.50", "currency": "PLN", "multipliers": [ {"kind":"line","rule_id":"ler_winter_x2","value":"2.000"}, {"kind":"tier","tier_id":"ltr_gold","value":"1.500"} ] },
    "balance_after": { "available": 1240, "pending": 1378 }
  }
}
```

Example `loyalty.tier_changed`:
```json
{
  "type": "loyalty.tier_changed",
  "data": {
    "member_id": "lmb_7Hq…", "customer_id": "cus_2Wd…",
    "old_tier": { "id": "ltr_silver", "name": "Silver", "rank": 1 },
    "new_tier": { "id": "ltr_gold", "name": "Gold", "rank": 2 },
    "direction": "upgrade", "reason": "qualification",
    "qualifying_value": "3042", "metric": "points",
    "period_end": "2027-12-02", "valid_until": "2027-12-02",
    "benefits": { "earn_multiplier": "1.500", "free_shipping": true, "early_access_hours": 48, "custom_perks": ["Priority support"] }
  }
}
```

### 10.2 Consumed

| Event | Source | Handling |
|---|---|---|
| `customer.created` | F14 | Auto-enroll (automatic, non-guest); signup rule; referral code pending link (`data.referral_code` if F14 passes it) |
| `customer.updated` | F14 | `is_guest_profile` true→false ⇒ enroll; `birth_date` change ⇒ `birth_date_changed_at`; `email_verified_at` set ⇒ guest claim |
| `customer.deleted` | F14 | Close member (BR-F20-06) |
| `customer.merged` (assumed F14) | F14 | Move source member's lots/ledger (new `import`-style transfer entries) into target member; tiers: max rank |
| `review.published` | F14 | review / photo_review rules (`data.has_media`, `rating`, `body_length`, `verified_purchase`) |
| `review.rejected` / `review.deleted` (assumed F14) | F14 | Reverse review award within 30 days |
| `order.created` | F18 | Commit checkout redemptions; referral first-order detection (pre-check) |
| `order.paid` | F18 | Purchase earn (if `earn_trigger = order_paid`); first_order; referral qualification step; tier spend/orders metric |
| `order.fulfilled` | F18 | Purchase earn if `earn_trigger = order_fulfilled`; delivery fallback anchor |
| `order.fulfillment.delivered` | F18/F17 | Set `available_at` for pending lots; referral `qualifies_at` |
| `order.updated` (customer_id linked) | F18 | Guest claim for linked orders |
| `order.cancelled` | F18 | Reverse earn; restore redemptions; referral reject |
| `order.refunded` | F18 | Pro-rata reversal (§8.4) and restore (§8.10); referral checks |
| `order.return.completed` | F18 | Same as refund when return produced a refund (dedupe by refund id) or store-credit resolution (basis reduced) |
| `voucher.code_redeemed` | F13 | Redemption `issued → used` (match `voucher_code_id`); referral voucher usage stats |
| `messaging.consent.changed` | F19 | `channel = email`, topic marketing (`topic_key` in program-configured marketing topics, default `newsletter`), `new_status = subscribed` ⇒ newsletter_opt_in rule, once per customer |
| `tracking.event.recorded` | F19 | custom_event rules (name match, property filters, trust) — only for events with `customer_id`; visitor-only events ignored |
| `checkout.updated` / `checkout.completed` / F15 expiry | F15 | Refresh/release holds |
| `promotion.ended` | F13 | none (informational) |

## 11. Permissions

| Code | Grants |
|---|---|
| `loyalty:read` | View program, rules, tiers, rewards, members, ledger, redemptions, referrals, reports |
| `loyalty:write` | Create/update program, channels, earn rules, tiers, rewards, referral program settings; enroll/suspend members; set tier; mark custom reward fulfilled |
| `loyalty:adjust_points` | Manual points adjustments, bulk adjust, import balances, create/cancel redemptions on behalf of members |
| `loyalty:manage_referrals` | Approve/reject referrals, override fraud holds, disable codes, manual referrals |
| `loyalty:export` | Export members, ledger, redemptions, referrals |

Default role mapping (proposal to F02): Store admin — all; Marketing manager — read, write, manage_referrals, export; Customer support — read, adjust_points; Read-only — read.

## 12. Dashboard UI

Navigation (F25): **Marketing → Loyalty** with tabs: Overview · Members · Earn rules · Tiers · Rewards · Redemptions · Referrals · Settings. All screens respect the environment switcher; non-production environments show a "Sandbox — points have no monetary value" banner.

### 12.1 Empty state / setup wizard
Shown when no program exists: illustration, headline "Reward repeat customers", three template cards (**Simple points**, **Tiered club**, **VIP by spend**) + "Start from scratch". Wizard (5 steps, progress bar, draft auto-saved each step; "Exit" keeps draft):

| Step | Fields | Validation / helpers |
|---|---|---|
| 1 Basics | Program name, points name plural/singular (live preview "You have 120 Stars"), enrollment mode (radio with explanation), guest claim toggle + lookback days, terms URL | Names required; preview in all enabled locales with translation link |
| 2 Earning & value | Per channel table: enabled, earn rate ("1 Star per 1.00 PLN"), point value ("1 Star = 0.05 PLN"), computed **return %** badge (green ≤ 5 %, amber 5–10 %, red > 10 % "High cost"), min redeem, step, max % of order. Earn basis checkboxes (tax, shipping, gift cards, store credit). Rounding select | Point value > 0; warn if return % differs > 2× between channels |
| 3 Availability & expiry | Pending mode (immediate / fixed days / after return window — shows channel return windows from F18), pending days; expiry policy (none / N months after available / after N months of inactivity) + warning offsets chips (30, 7) | expiry months 1–120 |
| 4 Tiers (optional) | Toggle "Use tiers"; metric, period, retention, grace, downgrade mode; tier rows (name, threshold, multiplier, benefits quick toggles) | Increasing thresholds; base tier fixed at 0 |
| 5 Rewards & launch | Suggested rewards (pre-filled from point value: e.g. 400 Stars = 20 PLN), earn rules quick toggles (signup 100, newsletter 50, review 50, birthday 200), backfill options, launch summary with estimated monthly cost from `loyalty.program.simulate` | Activate button requires `loyalty:write`; shows blocking errors list |

### 12.2 Overview
- KPI cards (period selector 7/30/90 days/12 months, compare to previous): Members (total, new), Active members (earned or redeemed in period), Points earned, Points redeemed, Redemption rate, Breakage rate, Outstanding liability (amount + "expected" after breakage), Revenue from members (orders by members, share of total), Repeat purchase rate members vs non-members.
- Charts: earned vs redeemed vs expired (stacked bars by week), tier distribution (donut), top earn rules (bar), top rewards (bar), referral funnel (clicks → signups → qualified → rewarded).
- Alerts strip: holds awaiting review (count → Referrals filtered `on_hold`), custom rewards pending fulfilment, members with debt, budget exhausted rules.

### 12.3 Members list
Columns: Customer (name, email), Status badge, Tier (color chip), Available, Pending, Lifetime earned, Next expiry (points + date), Last activity, Enrolled. Filters: status, tier, balance range, expiring within N days, has debt, enrolled date, last activity. Sort: any numeric column. Saved views (F25). Bulk actions: Adjust points (modal: points, reason, note → `points_adjust_bulk`, > 100 rows ⇒ F23 bulk op), Set tier, Suspend, Export. Empty state: "No members yet — customers join automatically when they register" (or opt-in variant with link to storefront API docs).

### 12.4 Member detail
Header: name/email (link to F14 customer), status, tier badge with "valid until / grace until / locked until", actions menu (Adjust points, Set tier, Suspend/Reactivate, Opt out, Recalculate, View in F19 people profile).
Panels:
- **Balance card**: available, pending (expand → pending schedule with dates & orders), held (link to checkout), debt (red), value in currency.
- **Tier progress**: bar to next tier with metric, period dates, qualifying value, history list (`loyalty_tier_history`).
- **Ledger** table: date, type icon, description (rule/reward/reason; order number link), points (+green/−red), status (pending/available), expiry, actor; filters by type; row expand shows breakdown JSON rendered as a table (lines, multipliers, caps) and lot allocations.
- **Lots** (advanced toggle): lot id, original, remaining, status, available_at, expires_at.
- **Redemptions**: reward, points, status, code (copy), expires, actions (Cancel, Mark fulfilled).
- **Referrals**: as referrer (code, stats, list) and as referee.
Adjust points modal: +/− toggle, points input (≤ 1 000 000), reason select (required), note (required for `other`), "Show note to customer" checkbox, available immediately toggle, expiry override (days); preview "New available balance: 1 440". Error inline: "Customer has only 120 spendable Stars".

### 12.5 Earn rules
List grouped by type sections ("Purchases", "Account & engagement", "Campaigns", "Custom events") with columns: Name, Type, Award (e.g. "×2", "50 Stars", "1 per 1 PLN"), Conditions summary chips, Window, Caps, Awarded (count / points, budget progress bar), Active toggle. System purchase rule pinned and non-deletable. Synthetic row "Refer a friend" links to Referrals settings.
Rule editor (side sheet): type select drives form; sections: Award (mode, value), Conditions (channels, tiers, segments picker from F19, min order per currency, product selector with include/exclude tabs reusing F13 selector component, review conditions, event name autocomplete from F19 event schema registry with property filter builder), Schedule (start/end in store timezone), Limits (per member count/points per period, total budget), Points availability (program default/immediate) & expiry override, Storefront (show, description, CTA URL/network). Live **preview**: choose a recent order or a customer → shows computed points via `earn_rule.preview`. Validation messages: "Multiplier must be between 1.001 and 10", "End date must be after start date", "Custom event rules on client-side events can be abused — require trusted source" (warning).

### 12.6 Tiers
Visual ladder (horizontal cards ordered by rank) + table: Name, Threshold, Retention threshold, Multiplier, Benefits icons, Members count, Segment link (F19), Free shipping promotion link (F13). Drag to reorder is **not** allowed (rank = threshold order, auto-sorted). Tier editor: name/description (translations), threshold, retention threshold, invite-only, multiplier, color/icon, benefits (free shipping with channel/min order/method pickers; early access collection picker + hours; birthday gift points/reward; custom perks list). Program-level tier settings card (metric, period, retention months, grace, downgrade mode) with warning modal on change: "Changing qualification will re-evaluate 12 408 members. Upgrades apply immediately; downgrades follow validity and grace."

### 12.7 Rewards catalog
Grid of cards (image, name, cost, type badge, status, stock "37 left", redeemed count) + list toggle. Editor: type, name/description, points cost, value per currency (rows for each enabled channel currency, required), percent & cap, free product variants picker (F07), voucher template (auto-created or choose existing F13 template), validity days, min order, redeem in (account/checkout/both), channels, tier eligibility, per-member limit & period, stock, availability window, refund on expiry, image. Value sanity hint: "This reward gives 20 PLN for 400 Stars (0.05 PLN/Star) — matches channel point value" or warning when > 1.5× channel value.

### 12.8 Redemptions
List: date, member, reward / "Points at checkout", type, points, status, code, order link, channel. Filters: status (incl. `pending_fulfillment` quick filter), type, reward, date. Actions: cancel (with restore toggle), mark fulfilled (note). Custom rewards queue view.

### 12.9 Referrals
- **Settings**: status, referrer/referee reward editors (type select → points/voucher template/store credit per currency), referee timing, minimum order, return window wait, qualification window, new customers only, caps, code format & vanity, share URL template (preview per channel), share message (translations), invites toggle, fraud settings (checks toggles, weights sliders, hold/reject thresholds, auto-reject), terms URL.
- **List**: Created, Referrer, Referee (masked email until opened), Source, Status badge, Fraud score (0–100 color scale), Signals icons (address, card, device, IP, disposable, velocity), Qualifying order, Qualifies at, Rewards. Filters: status, score range, signal type, date, referrer. Bulk: approve/reject (on_hold only).
- **Detail / review**: side-by-side referrer vs referee comparison (emails, addresses hashed-match highlights, payment fingerprint match, devices/IP match counts, account ages, orders), timeline, decision buttons Approve / Reject (reason required, option revoke referee voucher if unused).
- **Codes** sub-tab: search by code/customer, regenerate, set vanity, disable.

### 12.10 Reports
Liability report (as-of date picker, group by channel/tier, CSV export), points flow (earned/redeemed/expired/reversed/adjusted by month), breakage trend, rule ROI (points issued vs orders influenced), tier movement matrix (from → to counts last 90 days). Uses `loyalty.report.*`.

### 12.11 Keyboard & AI affordances
`g l` go to Loyalty; `/` search members; in member detail `a` opens Adjust points. AI command palette (F25) examples: "Give 200 Stars to anna@example.com for late delivery", "How much liability do we carry in EUR?", "Create double points weekend for Winter collection" — routed to MCP tools with confirmation dialogs for writes.

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | `order.paid` delivered twice / out of order with `order.cancelled` | Idempotency key prevents double earn; if cancel processed first, earn handler checks order status and skips (logs `order_cancelled`) |
| E2 | Partial refund then full cancel | Cumulative reversal target = full points; delta reverses only remainder |
| E3 | Points earned, redeemed, then original order refunded | Order lot consumed ⇒ reversal debits other lots FIFO; insufficient ⇒ debt; member cannot redeem until repaid |
| E4 | Refund before points became available | Pending lot reduced; nothing touches available balance |
| E5 | Order with loyalty discount covering 100 % merchandise | Earn basis 0 ⇒ no purchase points (bonus fixed rules may still apply if conditions met) |
| E6 | Multi-currency member (PL & DE channels) | Points are currency-agnostic; value differs per channel; tier spend normalized to `tier_spend_currency` |
| E7 | Checkout held points, customer redeems reward in account in another tab | Spendable = available − held; second op fails `LOYALTY_INSUFFICIENT_POINTS` |
| E8 | Held points but checkout completes after hold expired | F15 calls `checkout_requote` before completion; expired hold is re-held if balance permits else discount removed and checkout returns `LOYALTY_POINTS_REDUCED` (price changed ⇒ shopper confirms) |
| E9 | Order edited (F18) reducing lines after earn | Treated like refund of removed basis (F18 emits `order.updated` with line changes → F20 recomputes target and reverses delta); increases do not add points (open question) |
| E10 | Program paused while orders in flight | Orders paid during pause don't earn (BR-F20-02); merchant may award via bulk adjust after resume ("Award missed points" action lists orders in pause window) |
| E11 | Customer changes birth date repeatedly | Birthday award requires `birth_date_changed_at` older than `birth_date_stable_days` and once per year |
| E12 | Leap-day birthdays | Awarded Feb 28 in non-leap years |
| E13 | Tier archived with members | Members moved to `move_members_to_tier_id`, history `lateral`, segment archived; promotions referencing the segment flagged in F13 |
| E14 | F13 voucher issuance down | Saga compensates (points restored), redemption `cancelled`, shopper error `LOYALTY_REWARD_ISSUE_FAILED`, retry allowed with new key |
| E15 | F19 identity signals unavailable | Fraud score computed without device/IP; signal `signals_unavailable` recorded; does not auto-reject |
| E16 | Referee uses referrer's referral code on referrer's own second account with same card | `same_payment_fingerprint` +60 ⇒ hold (≥ 40) |
| E17 | Referee places first order as guest then registers | Referral matched by normalized email at checkout (`code_at_checkout`); `referee_customer_id` filled on registration |
| E18 | Clock/timezone: expiry at DST change | Expiry uses date in store timezone end-of-day; job idempotent per lot |
| E19 | Concurrent debits on same member | Member row lock + lot `FOR UPDATE` in FIFO order; deadlock-free ordering (member then lots by id order) |
| E20 | Import sets balance below held points | Row error `LOYALTY_INSUFFICIENT_POINTS` unless `force` (then holds released) |
| E21 | Customer erasure while referral pending | Referral rejected (`manual`, note `customer_erased`); referee voucher deactivated if unused |
| E22 | Max balance reached | Credits truncated; ledger `breakdown.truncated_by_max_balance` |
| E23 | Earn rule edited after order placed but before paid | Rules evaluated at `placed_at` using rule **versions**? v1: current rule config with window check on placed_at (documented; open question for rule versioning) |
| E24 | Free product reward variant out of stock | Reward shown `eligible=false, ineligible_reason=out_of_stock` (F10 availability) |
| E25 | Very large ledger for a member (> 10 k entries) | Pagination; caches; recalc job streaming |

## 14. Non-functional

- **Performance**: `checkout_quote` / `requote` p95 < 50 ms (single member row + program channel cached); `early_access_check` p95 < 20 ms; earn processing ≤ 5 s after `order.paid` (p95); storefront `member.me` p95 < 100 ms (summary cache 60 s).
- **Throughput**: earn/reversal workers partitioned by `member_id` (ordering per member); 500 events/s per environment sustained.
- **Consistency**: All ledger + lot + member cache mutations in one DB transaction; caches verified nightly by a reconciliation job (Σ lots vs member caches vs Σ ledger) — mismatch ⇒ auto-recalculate + `integration_log`-style alert to staff.
- **Limits**: earn rules ≤ 200 per program (active ≤ 100); tiers ≤ 20; rewards ≤ 500 (active ≤ 200); conditions JSON ≤ 16 KB; adjustments ≤ 1 000 000 points per op; import ≤ 1 M rows per job; referral invites 10/day/customer.
- **Retention**: ledger, lots, tier history, redemptions: lifetime of environment (financial liability records); referral rows 5 years after terminal state, then anonymized (emails nulled). Erasure: notes nulled, referee emails nulled, customer FK retained for anonymized customer row (F14 anonymization).
- **Security**: storefront ops never expose other customers' data; referral `validate_code` returns referrer first-name initial only; codes not enumerable (rate-limits, uniform responses); voucher codes in webhooks only for endpoints with `loyalty:read`; adjustments audited with before/after balances.
- **Sandbox**: non-production environments fully functional; F13 vouchers issued as test; liability reports labelled "test data".
- **Metering**: no billable meter in v1 (F03 may gate the module by plan entitlement `loyalty.enabled`, `loyalty.max_members`).

## 15. Acceptance criteria

- **AC-F20-01** Given an active program with PLN channel rate 1 pt/PLN, net basis, floor rounding, When an order with 2 lines (net after discounts 300.00 + 112.50), shipping 15.00, is paid, Then one `earn` entry of 412 points is created with status per pending mode and `loyalty.points_earned` is emitted once even if `order.paid` is delivered twice.
- **AC-F20-02** Given a line-scope rule "×2 for collection Winter" and Gold tier multiplier 1.5, When the order of AC-01 has the 300.00 line in Winter, Then points = floor((600 + 112.5) × 1.5) = 1068 and the breakdown lists both multipliers.
- **AC-F20-03** Given `pending_mode = return_window` and return window 14 days, When the order is delivered on 2026-12-05, Then the lot's `available_at` = 2026-12-19 and on that date the release job moves it to available and emits `loyalty.points_available`.
- **AC-F20-04** Given a pending lot of 1068 points, When 50 % of the basis is refunded, Then 534 points are reversed from that lot, and when the rest is refunded, a further 534 are reversed (total = 1068, no drift).
- **AC-F20-05** Given a member with available lots A (100, expires 2027-01-31) and B (300, expires 2027-06-30), When 250 points are redeemed, Then allocations are A:100, B:150 and A becomes `consumed`.
- **AC-F20-06** Given a member who spent all points and then gets a full refund of an earning order (500 pts), When `negative_balance_policy = allow_debt`, Then `points_debt = 500`, redemptions fail with `LOYALTY_INSUFFICIENT_POINTS`, and the next 600-point credit repays 500 and creates a lot of 100.
- **AC-F20-07** Given PLN point value 0.05 and max 30 % of order, When a checkout with discountable subtotal 200.00 requests 2 000 points (100.00), Then the quote max is 1 200 points (60.00) and applying 2 000 returns `LOYALTY_REDEMPTION_LIMIT`.
- **AC-F20-08** Given 1 200 points applied in checkout, When the order is created, Then the redemption becomes `committed`, a `redeem` ledger entry of −1200 exists with FIFO allocations, held balance returns to 0, and the order carries AppliedDiscount `source=loyalty, source_id=lrd_…` reducing the tax base.
- **AC-F20-09** Given a committed checkout redemption of 1 200 points, When the order is cancelled, Then 1 200 points are restored into original lots (non-expired) and `loyalty.points_reversed` with `direction=redemption_restored` is emitted.
- **AC-F20-10** Given reward "20 PLN off for 400 Stars" with validity 90 days, When a member redeems it in account, Then 400 points are debited, an F13 voucher code bound to the customer with expiry +90 days is returned, and on `voucher.code_redeemed` the redemption becomes `used`.
- **AC-F20-11** Given F13 issuance fails 3 times, When a member redeems a reward, Then points are restored, redemption `cancelled`, and error `LOYALTY_REWARD_ISSUE_FAILED` is returned.
- **AC-F20-12** Given `expiry_policy = fixed_lot`, 12 months and warnings {30,7}, When a lot expires on 2027-12-19, Then `loyalty.points_expiring` is emitted on 2027-11-19 (days_before 30) and 2027-12-12 (7), and on 2027-12-20 the remaining points expire with one `expire` entry and `loyalty.points_expired`.
- **AC-F20-13** Given `expiry_policy = inactivity` 12 months, When a member has no purchase or redemption for 12 months, Then all available points expire; pending points remain.
- **AC-F20-14** Given tiers Base 0 / Silver 1 000 / Gold 3 000 points rolling 12 months, When a member's qualifying points reach 3 042, Then the member is upgraded immediately to Gold, `loyalty_tier_history` has an `upgrade` row, F19 tier segment includes the member and `loyalty.tier_changed` is emitted.
- **AC-F20-15** Given Gold valid until 2027-12-02, grace 30 days, `to_qualified`, When on 2027-12-03 the qualifying value is 1 500, Then `tier_grace_until = 2028-01-02`; when on 2028-01-03 it is still 1 500, Then the member is downgraded to Silver with reason `grace_expired`.
- **AC-F20-16** Given a manual tier set to Gold locked until 2027-06-30, When the daily job runs before that date, Then no downgrade happens.
- **AC-F20-17** Given Gold free shipping enabled for PL channel, When a Gold member's checkout in PL is priced, Then F13's system promotion `loyalty_tier_free_shipping:{gold}` applies a 100 % shipping discount.
- **AC-F20-18** Given a review rule 50 pts with cap 5 per month, When a member gets their 6th review published in a month, Then no points are awarded and the skip is logged with `cap_reached`.
- **AC-F20-19** Given a birthday rule 200 pts and a member whose birth date was set 10 days ago (stable days 30), When the birthday job runs, Then no award; a year later it awards once with key `earn:birthday:{customer}:{yyyy}`.
- **AC-F20-20** Given newsletter rule 50 pts, When F19 emits `messaging.consent.changed` email/newsletter → subscribed twice (after an unsubscribe in between), Then points are awarded only once.
- **AC-F20-21** Given a custom-event rule for `app_installed` requiring trusted source, When the event arrives from the client-side publishable key (`is_trusted=false`), Then nothing is awarded; from a server key, 100 points are awarded once per tracked_event id.
- **AC-F20-22** Given F19 node calls `loyalty.points_adjust` with `idempotency_key=jen:E:N` twice, Then one ledger entry exists and both calls return the same `ledger_entry_id`.
- **AC-F20-23** Given `enrollment_mode = opt_in`, When F19 calls `points_adjust` for a non-member, Then error `LOYALTY_NOT_MEMBER`.
- **AC-F20-24** Given an import of 10 000 rows in `set_balance` mode, When processed, Then each existing customer's available balance equals the row value, re-running the same job creates no new entries, and invalid emails produce row errors.
- **AC-F20-25** Given a referral program (referee 15 % voucher on signup; referrer 500 pts after return window; min 100 PLN), When a referee registers with code, places a 150 PLN order, it is paid and delivered, and the return window passes without refund, Then the referral goes pending → awaiting_qualification → qualified → rewarded, the referrer gets 500 available points and events `referral.qualified` and `referral.rewarded` (referrer) are emitted.
- **AC-F20-26** Given referrer and referee share a payment card fingerprint, When the referee's first order is paid, Then the score ≥ 60, the referral is `on_hold` and appears in the review queue; approving after the return window rewards the referrer.
- **AC-F20-27** Given a customer applies their own code (same normalized email `anna+x@gmail.com` vs `a.nna@gmail.com`), Then `REFERRAL_SELF_REFERRAL`.
- **AC-F20-28** Given referrer cap 10 per year, When the 11th referral qualifies, Then it is `rejected` with `cap_reached` and the referee keeps their reward.
- **AC-F20-29** Given outstanding 1 000 000 points and liability point value 0.05 PLN and expected breakage 20 %, When the liability report runs, Then liability = 50 000.00 PLN and expected = 40 000.00 PLN.
- **AC-F20-30** Given tier `early_access` for Gold on collection "New drops" 48 h, When a Gold member adds a product whose `available_for_purchase_at` is in 24 h, Then `early_access_check` returns allowed=true; for a Silver member false.
- **AC-F20-31** Given the program is paused, When an order is paid, Then no points are earned and storefront redemption ops return `LOYALTY_PROGRAM_INACTIVE`, while `member.me` still returns balances.
- **AC-F20-32** Given a guest placed an order 20 days ago with email X and `allow_guest_earning_claim`, When the customer registers with X and verifies the email, Then purchase points for that order are credited (available if its return window already passed).

### F20.1 as built (part 1)

The program and member core is built (migration `0109_loyalty_core`, `apps/api/src/loyalty`, worker consumer `loyalty`). Where it differs from the sections above:

- **Operation names have two parts** (01 naming): `loyalty_program.get/create/update/activate/pause/resume/archive`, `loyalty_program_channel.upsert/delete`, `loyalty_member.list/get/enroll/suspend/reactivate/opt_out` stand for the `loyalty.program.*`, `loyalty.member.*` names of §9.2–§9.3. Event types keep the §10.1 names (`loyalty.program.activated`, `loyalty.member.enrolled`, …); `loyalty.program.updated` also carries channel changes (`changes["channels.<chn_id>"]`). Added: `loyalty.member.closed` (BR-F20-06).
- **Not yet built:** translations of the program description (rich text; the generic F05 operations take plain text only, see "Translations and images as built"), the storefront opt-in (`member.me`/`join`, with F20.10), the "system purchase rule" activation check (F20.4) and the tier checks (F20.6). Activation now checks: ≥ 1 enabled channel and a set liability value; failures are `INVALID` with `details.problems`.
- **Backfill** runs inside `loyalty_program.activate` (pages of 500 registered active customers) and returns `enrolled_count`; past orders are read by the points job (`backfill_historical_orders_days`, F20.3 part 2).
- **Opt-out** sets the balance caches to zero; the `expire` ledger rows (reason `opt_out`) come with F20.2. `customer.deleted` closes the member the same way (reason `account_closed`).
- **Archive** without `force` answers `DEPENDENCY` with `details.members_with_points` (BR-F20-02).
- `loyalty_member.tier_id` has no foreign key until `loyalty_tier` exists (F20.6).
- Customer name and email in member responses need `customers:read` as well; otherwise `customer` is null.
- **Dashboard (part 1):** `/loyalty` shows a one-page setup form instead of the §12.1 five-step wizard (basics, enrollment mode, liability currency and point value; channels are added in Settings), then tabs Overview (member counts by status), Members (§12.3 columns without tier and expiry; status filter; suspend with reason, reactivate, opt out; enroll by customer id) and Settings (basics and expiry; per-channel earn rate, point value, return % badge per §12.1 step 2, redemption limits, add/remove). Activate offers the backfill; blocked activation lists the `details.problems`. Tiers, earn rules, rewards, redemptions, referrals and reports come with their slices.
- Customers (F14) and channels (F05) are read through the `LoyaltyCustomers` / `LoyaltyChannels` ports, implemented on the owner side (`customers/loyalty-links.ts`, `channels/loyalty-links.ts`). The worker consumer writes only F20 tables.

### F20.2 as built (part 1)

Ledger and lots are built (migration `0110_loyalty_ledger`, `apps/api/src/loyalty/points.ts`): `creditPoints` (§8.3, debt repaid first), `debitPoints` (§8.5 FIFO by `expires_at`, `available_at`, id; pending lots only through `prefer_lot` or a whole-balance expiry) and `expireAll` (BR-F20-04). After every movement the member's balance caches and next-expiry cache are rebuilt from the open lots. Where it differs from the sections above:

- **Operations:** `loyalty_points.adjust` (POST `/loyalty/points/adjust`, `loyalty:adjust_points`; output `{ ledger_entry_id, balance_after }`), `loyalty_ledger.list`, `loyalty_lot.list` (POST `/loyalty/lots`), `loyalty_member.recalculate`. Not yet: `points_adjust_bulk`, export/import (F23), the journey auto-enroll path of §9.5.
- **Public ids:** ledger entries are `lle_…` (prefix added to 02 with this slice); lots `llt_…`.
- `loyalty_points_ledger.customer_id`, `order_id`, `earn_rule_id`, `related_entry_id` and `lot_id` carry no foreign keys (customer is F14's; the others arrive with their slices or point at the same table); the member FK cascades.
- An adjustment with `available_immediately: false` is pending until now + `pending_days` (at least one day).
- **Points job (§8.6):** one scheduled job `loyalty.points` every 15 minutes (worker schedule, processed by the API `LoyaltyModule`) runs release_pending, expire and expiry_warnings for every environment with an active or paused program. Every step is idempotent (ledger keys `expire:lot:{id}`, `expire:inactivity:{member}:{last activity}`, `debt:lot:{id}`; lot status; the lot's `expiry_warnings_sent`), so it does not wait for 01:00/02:00 store time. A released lot repays debt with a `debt_settlement` entry. Warnings are sent for `fixed_lot` only; inactivity warnings and activity types are in the F20.4 part 2 notes. Events `loyalty.points_available` and `loyalty.points_expiring` are declared with the payloads of §10. This covers F20.5 (expiry) apart from inactivity warnings; AC-F20-12 and AC-F20-13 are tests (`loyalty-jobs`, `loyalty-inactivity`). Manual adjustments do not count as activity for `inactivity` expiry; only purchase earn and redemption do (default `inactivity_activity_types`).
- Opt-out expires every open lot (pending too) in one `expire` entry with `reason_code = opt_out` and emits `loyalty.points_expired`. `customer.deleted` in the worker still only zeroes the caches (the worker has no ledger code yet).
- Archive with `force` does not expire balances yet.
- Dashboard: the Members tab has **Adjust points** (direction, points, reason, note, public note, available now / allow debt, balance preview, BR-F20-50 note rule) and **History** (ledger: date, type, points, reason, balance after).

### F20.3 as built (part 1)

Purchase points (`apps/api/src/loyalty/order-earn.ts`, migration `0111_loyalty_order_work`):

- **Order events through a queue:** the worker consumer `loyalty` writes `order.paid`, `order.fulfilled`, `order.fulfillment.delivered`, `order.cancelled` and `order.refunded` into `loyalty_order_work` (one row per order, kind and reference: refund id, fulfilment id), only while a program is active or paused. The points job drains it first in each run: it reads the order through F18 `order.get` and the return window through `channel_order_settings.get` (03 C-27), never F18 tables. A row that fails is retried up to 5 times and keeps its last error.
- **Earn (§8.1–§8.3):** at `earn_trigger`, one `earn` entry per order (key `earn:order:{id}:purchase`, `rule_type = purchase`, `earn_rule_id` NULL until the system purchase rule of F20.4) from the line totals after discounts (net or gross), without gift lines, gift cards and `earn_excluded_product_kinds`, plus shipping when included; points = basis × `earn_points_per_unit` with `rounding_mode`, exact in minor units. `max_points_per_order` and `max_balance` truncate. Multipliers (line, campaign, tier) are 1 until F20.4 and F20.6.
- **Pending (BR-F20-13):** `immediate` ⇒ available; `fixed_days` ⇒ `paid_at + pending_days`; `return_window` ⇒ pending without date until delivery sets `max(paid_at + pending_days, delivered + return_window_days)`; `order.fulfilled` sets `fulfilled_at + delivery_fallback_days + return_window_days` while no delivery did. The points job releases them (§8.6).
- **Reversal (§8.4):** cancellation reverses everything; a refund reverses pro rata to the refunded basis (line `quantity_refunded`, shipping by the share of shipping refunded), cumulative and ROUND_HALF_UP, from the order's own lot first and then FIFO; what cannot be taken becomes debt (`allow_debt`) or is written off.
- Events `loyalty.points_earned` and `loyalty.points_reversed` are declared with the payloads of §10. AC-F20-01, 03 and 04 are tests (`loyalty-order-earn`).

### F20.3 as built (part 2)

- **Tenders (BR-F20-11):** `earn_exclude_gift_card_tender` and `earn_exclude_store_credit_tender` take the tender off the basis pro rata over the lines and shipping; the rounding remainder goes to the largest part.
- **Refunds and edits (§8.4, E9):** every reversal is computed against the order as it is now: a line's smaller total after cancelled units and edits (each line of the breakdown keeps its `total_minor`), its refunded units, refunds of an amount without units, refunded shipping and money given back on the order as a whole (goodwill, price adjustment; not an edit's settlement or a duplicate charge). `order.updated` with `changes.lines` queues the work kind `edited` (reason `order_edited`). A larger order earns nothing more. `order.return.completed` needs no step of its own: the return's refund arrives as `order.refunded`.
- **Points spent at checkout (§8.10):** a cancelled order gives all of them back, a refund the share of the loyalty discount allocated to what was refunded, cumulative per redemption.
- **Guest claim (BR-F20-16, AC-F20-32):** the worker queues `guest_claim` in `loyalty_event_work` (migration `0123_loyalty_earning`); with `allow_guest_earning_claim` the points job queues the customer's paid, not cancelled orders placed since `enrolled_at − guest_claim_lookback_days` (at most 100) as order work, so they earn through the normal path once. Refunds made before the claim are reversed in the same step.
- **Order history at activation (BR-F20-03):** `loyalty_program.activate` takes `backfill_historical_orders_days` (0–365). The points job reads the history in pages (at most 2,000 orders per run) after all new events; these points are available at once, start no referral steps and follow the program's rules of today.
- Reads of other modules' lists run through `readerContext` (permissions and a cursor codec); `jobContext` alone cannot answer a list.

### F20.10 as built (part 1)

Storefront operations (§9.6) with registry names of two parts: `storefront_loyalty.program` (GET `/loyalty/program`, publishable, `channel` required), `storefront_loyalty.me` (GET `/loyalty/me`), `storefront_loyalty.enroll` (POST `/loyalty/me/enroll`, `accept_terms: true`; source `storefront_opt_in`), `storefront_loyalty.opt_out` (POST `/loyalty/me/opt-out`, `confirm: true`; the balance expires as in the admin opt-out) and `storefront_loyalty.ledger` (GET `/loyalty/me/ledger`; notes only when public; `available_at`/`expires_at` from the entry's lot). The summary follows §9.6 with `tier`, `next_tier`, `referral` null and `rewards_available`, `earn_preview` empty until F20.6, F20.8, F20.11 and F20.4 (all filled since); `pending_schedule` carries `order_id` instead of the order number (F20 does not read F18 for it). `balance_value` uses the requested channel's point value, otherwise the program's liability value (not yet the member's last order channel). `ways_to_earn` lists the purchase rate, then the live non-system rules with `show_in_storefront` by priority (`name`, `description`, `points` or `multiplier` or `points_per_unit`, `ends_at`; F20.4). Not yet: `marketing_consent` forwarding to F19, `rewards.list_mine`, `reward.redeem`, `redemptions.list_mine`, the checkout operations and `social_follow.claim`.

### F20.4 as built (part 1)

`loyalty_earn_rule` (§5.6, migration `0112`; the migration and `loyalty_program.create` add the system purchase rule, `per_currency_unit`, whose rate stays `loyalty_program_channel.earn_points_per_unit`). Operations `loyalty_earn_rule.list/get/create/update/delete` (§9.3 names with two parts; list filters `rule_type`, `is_active`, `active_at`), events `loyalty.earn_rule.created/updated/deleted` and `loyalty.earn_rule.budget_exhausted`, error `LOYALTY_RULE_INVALID` with the field at fault. Of the system rule only name, description and `points_per_unit_override` change; deleting it answers `DEPENDENCY`; a rule that already awarded points is deactivated instead of deleted. Non-purchase rules default to `pending_override = immediate` (BR-F20-14).

`signup` (part 1): the points job awards the live signup rule with the lowest priority value once per member (ledger key `earn:signup:{member}`, source `customer`), only to active members enrolled after the rule was created or started, so a new rule does not pay every existing member; budget and `max_balance` truncate it.

Reviews (part 1, BR-F20-20): the worker consumer `loyalty` queues `review.published` with `incentive_eligible` and a customer (rating, body length, verified purchase, media) and `review.rejected` / `review.deleted` into `loyalty_event_work` (one row per kind and review). The points job awards every live `review` / `photo_review` rule whose `conditions.review` match (photo review needs media), once per review and rule (`earn:review:{review}:{rule}`), within per-member caps (`cap_period` calendar windows in UTC), budget and `max_balance`; a removal within 30 days reverses those awards (`earn_reversal`, reason `review_removed`, debt allowed).

Newsletter (part 1, BR-F20-15): `messaging.consent.changed` with channel `email`, `new_status = subscribed` and no topic or topic `newsletter` (program-configured topics come later) queues `newsletter_opt_in` once per customer while a program is active; the points job awards the live newsletter rule with the lowest priority value once per member (`earn:newsletter:{member}`, source `consent`).

§8.2 purchase earning uses the purchase rules: line `per_currency_unit` overrides and line multipliers by product selector, order multipliers (`max` and `multiply`, at most ×10), fixed purchase bonuses as their own `earn` entries (key `earn:order:{order}:rule:{rule}`, same basis in the breakdown so §8.4 refunds reverse them pro rata), `starts_at`/`ends_at` against `placed_at`, `channel_ids` and `min_order_amount`. Rounding is exact on the product (points × 10¹²). `budget_points_total` caps a rule's own entries and deactivates it when used up; for multipliers it is not counted yet. `expiry_months_override` sets the lot expiry of the rule's entries.

Not yet: `segment_ids` (such rules do not apply) and `custom_event` rules; both need F19.

Birthday points (F20.4, AC-F20-19, BR-F20-15, E11, E12): the points job awards the live `birthday` rule with the lowest priority to active members whose birthday is today in the store's time zone (F05 `store_settings.timezone`, through `LoyaltyChannels.timezone`) or within `conditions.birthday.days_before` (0–31, default 0), when they joined at least `min_membership_days` ago (default 30) and their birth date has not changed for `birth_date_stable_days` (default 30). F14 gives the birth dates through `LoyaltyCustomers.birthdays`; the worker sets `loyalty_member.birth_date_changed_at` on `customer.updated` whose `changes` name `birth_date`. 29 February is kept on 28 February in other years. Key `earn:birthday:{customer}:{yyyy}`, source type `birthday`; caps, budget and `max_balance` as for other fixed rules. The tier's `benefits.birthday_gift.points` (F20.7, BR-F20-48) is credited on the day itself, available at once, key `tier_birthday:{customer}:{yyyy}`, besides the rule. Rules with `tier_ids` apply to members of those tiers (F20.6).

Dashboard (§12.5, part 1): an "Earn rules" tab lists the rules by priority (name, type, award, window, awarded or budget progress, active switch) with edit and delete; the side-sheet editor covers award mode and value, review conditions (minimum rating and length, verified purchase) with a per-member cap, whole order or selected products (product picker), stacking, minimum order in the liability currency, schedule in the store timezone, budget, immediate availability, expiry override and "Ways to earn". The rest of §12.5 is in part 2.

### F20.4 as built (part 2)

- **Purchase rules:** product selectors by category (with its descendants), brand, collection and tag read the F13 catalogue facts of the line; `order_number_in_lifetime` compares the customer's order number (earlier orders that are not cancelled, + 1; at most 101); `cap_*` truncates a rule's own entries per member and period.
- **`first_order` (BR-F20-14/15):** the first matching live rule by priority, once per customer (key `earn:first_order:{customer}`, `first_order_awarded`), on the first order that is not cancelled; it follows the program's pending mode.
- **`account_anniversary`:** as birthday, on the day the customer account was created, from the first year on (key `earn:anniv:{customer}:{yyyy}`, F14 `LoyaltyCustomers.anniversaries`).
- **`social_follow`:** `storefront_loyalty.claim_social` (POST `/loyalty/me/social-follows`), honour system, once per member and rule. `ways_to_earn[]` answers `action` (`url`, `network`, `cta`; from the rule's `storefront_action`, http(s) only) and the member summary `claimed_rule_ids`; `earn_preview` answers the points for a review, a photo review, a birthday and a referral.
- **Inactivity (BR-F20-55):** only the program's `inactivity_activity_types` move `last_activity_at`; `login` comes from `customer.signed_in` through the worker. With `expiry_policy = inactivity` the `expiry_warning_days` warnings are sent once per date and offset (`loyalty_member.inactivity_warning_on`, `inactivity_warnings_sent`; a new activity starts them again) as `loyalty.points_expiring`.
- **`loyalty_earn_rule.preview`** (POST `/loyalty/earn-rules/preview`, `loyalty:read` and `orders:read`): the points of one order with and without a new or changed rule, from the same calculation as earning; nothing is written.
- **Dashboard (§12.5):** rules are grouped by type with their conditions as chips; the editor adds first order, anniversary and social follow, tiers, channels, order number, selectors by product, category, brand, collection and tag, per-member caps and the live preview on a chosen order. The activation dialog and the wizard ask for the days of order history. `custom_event` is not offered for new rules.

### F20.6 as built (part 1)

Tables `loyalty_tier` and `loyalty_tier_history` (§5.3, §5.4, migration `0115_loyalty_tiers`; `loyalty_member.tier_id` now references `loyalty_tier`). `free_shipping_promotion_id` came with F20.7 (migration `0122_tier_free_shipping`). `icon_asset_id` came with migration `0124_loyalty_rewards_tiers`. Not yet: `segment_id` (F19). Ranks are derived from the thresholds (rank 0 = the base tier, threshold 0) and re-assigned on every ladder change; the check allows ranks up to 40 because a re-rank moves tiers through 21–40 so the unique rank index never clashes (at most 20 active tiers). LOYALTY_TIER_INVALID (422) covers a missing base tier, a duplicate threshold or name, more than 20 tiers, retention above threshold, a base tier with a threshold, and `set_tier` with an inactive tier or a lock outside today … 3 years.

Operations (`loyalty.tier.*` of §9.2 as `loyalty_tier.list/get/create/update/archive/reevaluate`, plus `loyalty_member.set_tier` and `loyalty_member.tier_history`, prefix `lth`): `list` answers the whole ladder (no paging, at most 20) with `member_count` (active members). Create, a threshold or invite-only change and `reevaluate` re-evaluate every active member synchronously: upgrades and initial tiers only (reason `program_change`, BR-F20-44). `archive` moves the tier's members to `move_members_to_tier_id` or the next lower tier as `lateral` / `program_change` (a lock is kept); the base tier cannot be archived while other tiers exist (DEPENDENCY). Events `loyalty.tier.created/updated/archived`, `loyalty.tier_changed` (§10.1 shape) and `loyalty.tier_grace_started`.

Qualification (§8.7, BR-F20-40/41): `points` = earn entries net of earn reversals (+ adjust/import with `tier_count_adjustments`), the tier reach bonus excluded; `orders` = orders whose purchase points are not fully reversed; `spend` = the purchase earn basis in `tier_spend_currency` times the share not reversed (orders in other currencies do not count until FX). The window is bounded by its start only. Upgrades are immediate after a purchase earn, a signup/review/newsletter award and a counted adjustment; a new or re-enrolled member gets their tier at once, and members without a tier (bulk enrollment on activation) get theirs on the next points job. `tier_valid_until`: rolling = achieved + `tier_retention_months`, calendar_year = end of the following year, lifetime = none.

The daily pass of §8.7 runs in the points job (every 15 minutes; it is idempotent): an unlocked member past `tier_valid_until` keeps the tier with a new validity when the value reaches `retention_threshold_value ?? threshold_value`, otherwise grace starts (`tier_grace_until`, event) and after grace the member goes down per `tier_downgrade_mode` (`one_level`, `to_qualified`; `never` only renews validity). Dates are UTC days (store time zone later). The calendar-year reset job is not separate: a calendar-year member whose validity ends goes through the same pass. `set_tier` (BR-F20-43) sets the tier and `tier_locked_until` (also as `tier_valid_until`), direction by rank.

Earning (§8.2): the base purchase points are multiplied by the member's `earn_multiplier` at earning time (`breakdown.tier`, a `tier` entry in `breakdown_summary.multipliers`); `benefits.signup_bonus_on_reach` credits once per member and tier (key `tier_bonus:{member}:{tier}`, rule type `tier_bonus`, available at once). Free shipping is applied since F20.7 (below); the birthday gift is credited by the birthday run (F20.4 note above); early access is applied since F20.7 (below).

Free shipping per tier (F20.7, BR-F20-46, AC-F20-17): `loyalty_tier.create`, `update` (benefits or name) and `archive` keep one F13 shipping promotion per tier in step, found again by `external_reference` `loyalty_tier_free_shipping:{ltr_…}` and stored in `free_shipping_promotion_id` (answered as `prm_…` on the tier). Built on the existing F13 operations, not a `promotion.upsert_system` (none exists): `promotion.create` with `activate`, `promotion.update` (`rules_mode` replace), `activate`/`resume`, and when the benefit is off or the tier archived `end`/`unschedule` then `archive`; switched on again it is `unarchive`d and reused. The calls run as service calls with `discounts:write` and `discounts:publish` granted, so `loyalty:write` is enough for the merchant. Eligibility is `eligible_loyalty_tier_ids = [tier]` with `requires_login`, not an F19 segment (F19 tier segments are not built); F13 reads the member's tier through the `DiscountCustomers.loyaltyTierOf` port, which now answers the tier of an active member in an active program. One rule: `shipping_discount`, 100 %, channels from `benefits.free_shipping.channel_ids` or else the program's enabled channels (none ⇒ LOYALTY_TIER_INVALID `no_channels`), `shipping_method_ids` as given, and `min_order_amount` as a `subtotal gte` order predicate filled with `0` for each channel currency the benefit does not name (a missing currency would otherwise never match). The promotion is hidden on the storefront, carries `private_metadata.managed_by = "loyalty"`, and any F13 failure answers LOYALTY_TIER_INVALID on `benefits.free_shipping` and rolls the tier change back. Not yet: the read-only "Managed by Loyalty" state in the F13 dashboard (the promotion can still be edited there and the next tier change overwrites it).

Early access (F20.7, BR-F20-47, AC-F20-30; `loyalty/early-access.ts`): the benefit has `hours_before` and `collection_ids` (none = every product). F07's checkout catalog asks `earlyAccessOf` only for products whose `available_for_purchase_at` is in the future, with the customer of the checkout: a member with the tier or a higher one buys from `available_for_purchase_at − hours_before`. While a tier's window is open and the shopper does not qualify, adding the product answers EARLY_ACCESS_REQUIRED (422, `details.tier`, `details.opens_at`), and a line already in the cart (tier lost, signed out) gets the blocking problem of the same code; before any window it is VARIANT_NOT_AVAILABLE as for everyone. Product responses stay the same for every shopper (they are cached), so the shop asks `storefront_loyalty.early_access` (POST `/loyalty/me/early-access`, `channel`, `product_ids` ≤ 50, signed in) for products not on sale yet: `allowed`, `opens_at` and the tier of each product that a tier gets early.

Storefront: `storefront_loyalty.program` lists the active ladder (`tiers`, public benefits: free shipping flag, early access hours, birthday points, custom perks) with `tier_metric` and `tier_period`; the summary of `storefront_loyalty.me` has `tier` (with achieved, validity, grace and the qualifying value) and `next_tier` (`remaining_value`, `progress_percent`). `loyalty_member` answers the tier fields.

### F20.8 as built (part 1)

Tables `loyalty_reward` (§5.7) and `loyalty_redemption` (§5.10, with `issued_code`), migration `0116_loyalty_rewards`. `image_asset_id` came with migration `0124_loyalty_rewards_tiers`. Operations: `loyalty_reward.list/get/create/update/archive/reorder` (list answers the catalog in one page, at most 500, archived only on request), `loyalty_redemption.list/get/create_for_member/cancel/mark_fulfilled` (`POST /loyalty/redemptions/{id}/fulfil`), storefront `storefront_loyalty.rewards` (GET `/loyalty/me/rewards`, the spec's `loyalty.rewards.list_mine`), `storefront_loyalty.redeem` (POST `/loyalty/me/redemptions`, `idempotency_key` in the body; the key is scoped to the shopper) and `storefront_loyalty.redemptions` (GET `/loyalty/me/redemptions`). `storefront_loyalty.program` lists the rewards live in the channel and the summary's `rewards_available` the ones the member can redeem now. Events `loyalty.reward.created/updated` (archive is an update), `loyalty.points_redeemed`, `loyalty.redemption.cancelled/fulfilled`, and `loyalty.points_reversed` (`redemption_restored`) when points come back. New error codes LOYALTY_REWARD_UNAVAILABLE (409, `details.reason`), LOYALTY_REDEMPTION_LIMIT (409), LOYALTY_REWARD_ISSUE_FAILED (502) and LOYALTY_REDEMPTION_STATE (409); a reward that breaks §5.7 is INVALID with the field.

Validation (§5.7): `fixed_amount_off`, `gift_card` and `store_credit` need a positive `value_by_currency`, `percent_off` 0.01–100 %, `free_product` at least one variant; gift cards, store credit and custom rewards are `redeem_in: account` (another value is INVALID); `max_per_member` without a period counts for life; `stock_total` cannot drop below `redeemed_count`; `channel_ids` must be program channels and `tier_ids` tiers of the program.

Account redemption (§8.8, BR-F20-30, BR-F20-35, BR-F20-36): program active, member active, channel enabled with redemption on, reward live in the channel (status, window, channel), stock, tier (`tier_ids` and `min_tier_rank`), the per-member limit (redemptions not released or cancelled in the current UTC day/week/month/year), no debt and enough spendable points. The redemption, the FIFO `redeem` debit and F13's issuance run in one transaction through F13's operations (`voucher.create`, `voucher.issue_personal_code`, `gift_card.create` with source `loyalty`, `store_credit.credit` with source `loyalty_conversion`) with the loyalty module's service permissions: when F13 refuses, everything rolls back and the answer is LOYALTY_REWARD_ISSUE_FAILED with F13's code (there is no separate compensation and no retry). Code rewards: on the first redemption the reward creates its F13 voucher (`source: loyalty`, unique codes, login required, one use per code, listings per program channel from `value_by_currency`, percent or 100 % shipping, `min_order_by_currency` as minimum spend, `max_discount_by_currency`) and stores it in `voucher_template_id`; a change of the terms clears it, so later codes come from a new voucher and issued codes keep theirs. Each redemption gets a personal code with prefix `LOY`, `issue_reference = lrd:{id}` and `voucher_validity_days`. Gift cards are promotional and issued to the customer (the number is answered once); store credit lands in the customer's account in the channel currency. Custom rewards wait in `pending_fulfillment` (staff notification comes with F25). The same idempotency key answers the same redemption without the code or card number again. `waive_points` (admin) issues without a debit.

Cancel (BR-F20-37): an issued code redemption (the F13 code is deactivated; LOYALTY_REDEMPTION_STATE when it was used) or a custom reward waiting for staff; gift card and store credit redemptions are final here. The points come back as a new available lot (`redeem_reversal`, expiry from the program), not into the original lots; `redeemed_count` goes down. Code tracking: the worker's loyalty consumer marks a redemption `used` (with the order) on `voucher.code_redeemed` of its code, and `issued` again on `voucher.code_released` of a redeemed code (order cancelled) while the code is still valid; the points job expires unused codes past `issued_expires_at` (`issued → expired`) and, when the reward has `refund_points_on_expiry`, gives the points back (`loyalty.points_reversed`, reason `voucher_expired`). A free product with several variants needs `selected_variant_id` (LOYALTY_REWARD_UNAVAILABLE, `details.reason` `variant_required` or `variant_not_in_reward`); each chosen variant has an F13 voucher of its own, found by `external_reference` `loyalty_reward:{lrw}:{version}:{var}`, so the code gives that product only. The shop reads the choices with their names in `free_products` of a reward. Not yet: the staff notification of custom rewards.

Dashboard (§12.7, part 1): a "Rewards" tab lists the catalog (type, points, value, redeemed of stock, status) with the editor (every type, image, products to choose from, minimum order, most taken off for a percentage, where it is used, limit per member and period, stock, lowest tier, start and end, active) and archive, and the latest redemptions with "Mark delivered" for custom rewards and cancel (points back).

### F20.9 as built (part 1: points)

Points at checkout (§8.9, BR-F20-31–34) through F15's `CheckoutLoyalty` port (`loyalty/checkout-points.ts`; F15 notes under its "F20.9" build notes). A hold is a `checkout_points` redemption with status `held`, `checkout_id`, `points`, `discount_amount` and `hold_expires_at` (the checkout's expiry, at least 7 days: F15 releases holds when the checkout expires, the points job releases any left over); `balance_held` is recomputed from the member's held redemptions after each change. Quote: the channel's `point_value_amount`, `min_redeem_points` (at least one step), `redeem_step_points`, `max_redeem_percent_of_order` of the discountable subtotal and `min_order_amount_for_redeem`; reasons `not_member`, `member_suspended`, `points_debt`, `below_minimum_order`, `not_enough_points`, `program_inactive`, `channel_disabled` (also when the checkout currency is not the channel's loyalty currency), and `not_signed_in` from F15. Apply checks membership, spendable points (`available − held + this checkout's hold`; LOYALTY_INSUFFICIENT_POINTS), minimum and step (LOYALTY_REDEMPTION_LIMIT) and replaces the checkout's hold; F15 refuses it with LOYALTY_REDEMPTION_LIMIT when the pipeline had to lower it (AC-F20-07). The discount's name is "{points} {points_name}". Commit (AC-F20-08): FIFO `redeem` debit with the order id (a shortfall goes to debt per BR-F20-34; the `loyalty.redemption.shortfall` event is not raised yet), status `committed`, `loyalty.points_redeemed` with `redemption_type: checkout_points`, `discount_amount`, `checkout_id` and `order_id`. Cancellation (AC-F20-09): the order work `cancelled` gives the points back as a new available lot (`redeem_reversal`, like the other restores, not into the original lots) when `restore_points_on_order_cancel`, status `reversed`, `loyalty.points_reversed` with `redemption_restored` / `order_cancelled`. Rewards at checkout and the `LOYALTY_POINTS_REDUCED` warning: part 2 below. Not yet: the earn basis lowered by the points discount (BR-F20-39 tax base is done by F15).

### F20.9 as built (part 2: rewards at checkout)

BR-F20-32, `loyalty/checkout-rewards.ts`. `checkout.loyalty_reward_apply` (POST `/checkout/{id}/loyalty/rewards`: `reward_id`, `selected_variant_id` for a free product with several variants) and `checkout.loyalty_reward_remove` (POST `/checkout/{id}/loyalty/rewards/remove`: `reward_id`), signed-in shopper of the checkout. `checkout.loyalty_quote` also answers `rewards`: the live rewards with `redeem_in` checkout or both, each with `applied`, `selected_variant_id`, `eligible`, `ineligible_reason` (`tier`, `limit`, `stock`, `program`, `member`, `below_minimum_order`, `one_per_type`, `not_enough_points`) and `points_missing`.

A reward on a checkout is a `held` redemption of type `checkout_reward`: its points count in `balance_held`, it takes one of the reward's stock and per-member limit at once, and it lasts as long as the checkout. One reward of a type per checkout (LOYALTY_REDEMPTION_LIMIT, `one_per_type`), any types together, and points after them. Applying the same reward again changes only the chosen product. The order of the calculation: amount and percentage rewards in the order they were added, each on what the one before left; then the points, whose maximum counts what is left; `free_shipping` takes what F13 left of the delivery price; `free_product` is a gift line (`checkout_line.gift_loyalty_redemption_id`) that only leaves with its reward. Every calculation checks the held rewards again (program, member, debt, window, tier, minimum order; not stock and limit, already taken): one that no longer applies is released with the warning `LOYALTY_REWARD_REMOVED`; `LOYALTY_POINTS_REDUCED` says that the points on the order went down.

Completion debits the points per redemption (`redeem`, `loyalty.points_redeemed` with `redemption_type: checkout_reward`, `reward_id`); expiry and removal release points and stock. A cancelled order gives points and stock back (`reversed`). On refunds an amount or percentage comes back in proportion like points (§8.10); free delivery and a free product only with the full refund.

### Translations and images as built (F20.1, F20.4, F20.6, F20.8, F20.11)

Tables `loyalty_program_translation` (`name`, `points_name`, `points_name_singular`), `loyalty_tier_translation`, `loyalty_earn_rule_translation`, `loyalty_reward_translation` (`name`, `description`) and `referral_program_translation` (`share_message`), registered in F05's translation registry, so `translation.*` and the Translations screens cover them; the loyalty editors link there. Storefront operations answer the published translation of the request's `X-Locale`, else the entity's own text. Not translated: the program's rich-text `description` and the titles of custom perks (values inside `benefits`). `loyalty_tier.icon_asset_id` and `loyalty_reward.image_asset_id` are images of the media library, reported to F09 as asset usages.

### F20.11 as built (part 1)

Tables `referral_program`, `referral_code` (prefix `rfc`) and `referral` (with `order_currency`, `referee_voucher_code` and `review_note`; `referee_visitor_id` waits for F19 identity signals), migration `0117_referrals`. Operations (two-part names): `referral_program.get/create/update/activate/pause` (`/referrals/program`), `referral.list/get/approve/reject` (`/referrals`), `referral_code.list/regenerate/disable` (`/referrals/codes`), storefront `storefront_referral.me` (GET `/referrals/me?channel=`), `.validate_code` (GET `/referrals/codes/{code}`, answers `referrer_initial` and `valid: false` for an unknown code instead of REFERRAL_CODE_INVALID), `.track_click` (POST `/referrals/clicks`) and `.apply_code` (POST `/referrals/me/apply`, signed-in shopper). Events `referral.program.updated`, `referral.created`, `.qualified`, `.rewarded` (per party), `.rejected`, `.on_hold`, `.expired`. Error codes REFERRAL_PROGRAM_INACTIVE (409), REFERRAL_CODE_INVALID (404), REFERRAL_SELF_REFERRAL (422), REFERRAL_NOT_ELIGIBLE (422), REFERRAL_ALREADY_REFERRED (409), REFERRAL_CODE_TAKEN (409, for vanity codes later).

Part 1 needs the loyalty program: the referral program joins it at creation (INVALID otherwise), the order steps come from the loyalty order work (`loyalty_order_work`, queued while the loyalty program runs) and the qualification job runs with the points job. Codes: `code_prefix` + random Crockford base32 of `code_length`, one active code per customer, created on the first `referral.me` (BR-F20-60); `regenerate` disables the old one. Not yet: the F19 `referral_link_clicked` tracked event (needs F19 tracking).

Apply (BR-F20-61–63): active code, self-referral by customer or normalized e-mail (lowercase, no `+tag`, Gmail without dots; AC-F20-27), one live referral per friend (customer or normalized e-mail), new customers only through F18 `order.list` (any order not cancelled), fraud score at once; the welcome reward is issued at once when `on_signup` (personal code with prefix `REF` from the program's F13 voucher, store credit in the channel currency with source `promotion`, or points), unless the score reaches `reject_threshold` with `auto_reject` (then the referral is created `rejected` with `fraud`). Fraud score (§8.11, part 1): `disposable_email` (a short built-in list of throwaway domains), `referee_email_similar` (same domain, local parts within edit distance 2) and `velocity`; payment fingerprint, device and IP wait for F16 and F19 signals; same address and gift-card-only payment are in part 2.

Order steps (§8.12): `paid` takes the friend's pending referral (by customer, else e-mail): an earlier order not cancelled → `rejected existing_customer`, placed after `expires_at` → `expired`, merchandise net after discounts below `min_order_by_currency` → `rejected below_minimum`; otherwise the score is computed again and the referral is `on_hold` (score ≥ hold, unless staff approved it), `rejected fraud` (≥ reject with auto_reject) or `awaiting_qualification`. With `require_return_window_passed`, delivery sets `qualifies_at` = delivery + the channel's return window (fulfilment when there is no delivery); otherwise it is the payment. Cancellation, or a refund leaving no merchandise or less than the minimum, rejects. The job qualifies due referrals, checks the referrer cap (rewarded referrals in the UTC month/year/lifetime; over it → `rejected cap_reached`, the friend keeps the reward; AC-F20-28), and rewards the referrer (points available at once, enrolling the referrer when needed; AC-F20-25); each referral in its own savepoint, so a refused reward waits for the next run. Pending referrals past `expires_at` expire. Staff approve an on-hold referral (it qualifies at once when past `qualifies_at`) or reject any referral not yet rewarded (`manual`). `referral.me` answers the code, the share link (`share_url_template` with the channel's storefront URL), both rewards, counts (clicks, friends, qualified, rewarded, points earned) and the last 50 friends with masked e-mails.

Dashboard (part 1): a "Referrals" tab with the program form (referrer points, the friend's welcome reward as store credit, points or nothing, minimum first order, rewards per customer per year, days to order), activate and pause, and the referrals with "only waiting for review", approve and reject.

### F20.11 as built (part 2)

Migration `0125_referral_signup_invites`: `referral.referrer_voucher_code`, table `referral_invitation` (`referral_program_id`, `customer_id`, `email_hash` = sha256 of the normalized e-mail, `created_at`; no address is kept) and `customer_login.pending_referral` (jsonb `{ code, channel_id }`).

- **Code at registration (BR-F20-61):** `customer.register` accepts `referral_code` and answers `referral`: `applied`, `pending_confirmation` or `not_applied` (null without a code). A wrong code or a referral that is refused never stops the registration. When the shopper can sign in at once, the referral is created at once (source `code_at_signup`); when the e-mail must be confirmed first, only the validity of the code is checked, the code waits on the unproven login (a repeated registration replaces it) and the referral, with its welcome reward, is created when the e-mail is proven. So nobody collects welcome rewards with addresses that are not theirs. F14 asks through its `SignupReferrals` port, which F20 implements.
- **Codes (BR-F20-68):** generated and vanity codes are also checked against F13 voucher codes. `referral_code.set_vanity` (PUT `/referrals/codes/vanity`, `loyalty:write`): 4 to 32 letters, digits and dashes, stored upper-case, one active vanity code per customer (the previous one stops working; the random one keeps working); `REFERRAL_CODE_TAKEN` for a code of someone else, a voucher code or a reserved word. A voucher reward needs a voucher that is active or scheduled (INVALID `not_active` when the program is saved). `referral.me` shows the vanity code when there is one, and its counts cover all codes of the customer. Only staff set vanity codes: §9.6 has no shopper operation for it, so `allow_vanity_codes` stays unused.
- **Manual referral:** `referral.create_manual` (POST `/referrals`, `loyalty:manage_referrals`): `referrer_customer_id`, `referee_customer_id`, `channel_id` (its currency for a store credit welcome reward; required for that reward) and `skip_fraud` (score 0, and the first order does not hold it again). Self-referral, new customers only and one live referral per friend apply. Source `admin`.
- **Invitations:** with `allow_invites_by_email`, `storefront_referral.invite_send` (POST `/referrals/me/invites`: `channel`, 1 to 5 `emails`, `message` up to 300 characters without links) sends F19's `referral.invitation` with the referrer's first name, the message, the friend's reward and the share link. 10 a day and 50 in 30 days per customer (`REFERRAL_INVITE_LIMIT`, 429, nothing is sent), and the same friend gets at most one invitation of the store in 30 days. The answer is only how many invitations are left today: it never says whether an address has an account. `referral.me` answers `invites` (`enabled`, `remaining_today`). A friend who then uses the code gets source `email_invite`.
- **Fraud score (§8.11):** adds, on the friend's first order, `same_address` (the delivery address equals an address of the referrer's account or of their orders of the last 24 months; street, postal code and country without case, accents, spaces and punctuation) and `gift_card_only_payment` (gift cards and store credit paid the whole order). Each check can be switched off in `fraud_settings.checks`. Payment fingerprint, device and IP still wait for F16 and F19 signals.
- **Review:** `referral.reject` takes `reason` (`manual`, `fraud`) and `revoke_referee_voucher`, which deactivates the friend's welcome code when it was not used (`referee_voucher_revoked` in the answer). `referral.get` and `referral.list` answer the names and e-mails of both sides with `customers:read` (`referrer`, `referee`), the friend's voucher code id and the store credit amounts; `referral.list` filters by `status`, `source`, `min_fraud_score`, `created_from`, `created_to` and sorts by `created_at` or `fraud_score`.
- **Erased customer (E21):** `customer.deleted` rejects the live referrals of that customer (`manual`, note `customer_erased`), removes the friend's e-mail from them and disables their codes.
- **Reward e-mail:** `referral.rewarded` carries `voucher_code` (the personal code), and `referral.me` answers it as `reward_code` of that friend, so the referrer finds it again. F19 now sends `referral.reward_earned` to the referrer (not to the friend) and `loyalty.reward_redeemed` with the code to the member; `loyalty.points_earned` when the merchant turns it on. Before, these notifications were in the catalog but no event reached them.
- **Dashboard (§12.9):** the program form covers every setting (points, discount code, store credit or nothing for both sides, when the friend gets theirs, caps, code format, link, message, terms, invitations, fraud checks, weights and thresholds). The Referrals tab has filters, a detail panel (both people, signals, order, dates, rewards, approve or reject with a reason) and "Add a referral"; held referrals can be approved or rejected several at once; a Codes list searches by code and gives a new, a vanity or no code. Not built: the comparison of devices and cards.

### F20.13 as built

Reports (`apps/api/src/loyalty/reports.ts`, contracts `operations/loyalty-reports.ts`), computed only from F20's tables, with two-part names: `loyalty_report.liability` (GET `/loyalty/reports/liability`, `loyalty:read` + `analytics:read`), `loyalty_report.breakdown` (GET `/loyalty/reports/breakdown`), `loyalty_report.tier_distribution` (GET `/loyalty/reports/tiers`) and, added for §12.2, `loyalty_report.overview` (GET `/loyalty/reports/overview`), all `read_action` and so MCP tools. Days are UTC days (store time zone later); every answer says `is_test_data` outside production (§14).

- **Liability (§8.13, AC-F20-29):** balances at the end of the `as_of` UTC day (now for today; a future day is INVALID) are rebuilt from the ledger: a lot holds `points_original` less the `lot_allocations` of debits up to then and counts as pending while `available_at` was later (or the lot is still pending); debt is the unallocated part of debits not written off (`breakdown.written_off` under `clamp_to_zero`) less `debt_repaid_points` and `debt_settlement` entries. `outstanding = available + pending − debt`, which equals Σ ledger points without `debt_settlement` entries (they move points from a lot to the debt) plus written-off points, and Σ members' `balance_available + balance_pending − points_debt` (the member cache keeps available and debt apart). Output as §9.3 plus `point_value`, `expected_breakage_percent`, the available points by expiry month for 12 months (`expiring`, `expiring_later_points`, `never_expiring_points`); amounts have 2 places, ROUND_HALF_UP; `expected_liability` is null without an expected breakage. `group_by=tier` uses the tier each member held at `as_of` (last tier history entry); `group_by=channel` splits by the currency of the member's last purchase earn (`breakdown.currency`; F20 keeps no order channel) valued at the point value of the program channel in that currency, members without a purchase in the liability currency.
- **Breakdown:** `from`, `to` (inclusive) and `granularity` (day ≤ 400 days, week and month ≤ 1 100 days); per bucket (first UTC day; weeks start on Monday) and in total: `earned` and `earned_by_rule_type` (ledger `rule_type`, `other` when empty), `reversed`, `redeemed` net of `redeem_reversal` and `redeemed_by_type` (the redemption's type), `expired`, `adjusted` (adjust and import, signed), `written_off`, `net_change` (the change of outstanding points), `breakage_rate`, `redemption_rate` (percent, null over 0), `members_enrolled`, `active_members` (earned or redeemed).
- **Tier distribution:** members active today per tier at `as_of` from the tier history (archived tiers only while they hold members), `members_without_tier`, and the 30- and 90-day movements (from → to counts, null from = first tier; upgrades, downgrades).
- **Overview (§12.2):** `period` 7d/30d/90d/12m up to today and the period before: members (total not closed, new), active members, points earned and redeemed, redemption and breakage rates; outstanding liability only with `analytics:read`; alerts (referrals on hold, rewards waiting for delivery, members with debt, rules whose budget is used up); top 5 earn rules (net points) and rewards (redemptions not held, released, cancelled or reversed); the referral funnel since the start (code clicks, referrals, qualified, rewarded). Revenue from members, repeat purchase rate and the cost of the points: part 2 below.
- **Dashboard:** the Overview tab shows the KPI tiles with the previous period, liability, the alerts strip, top rules and rewards, the referral funnel, member counts by status and members per tier; a new **Reports** tab has the liability (as-of date, grouping, expiry months; a note instead without `analytics:read`), the points flow table with breakage per bucket and totals, and the 90-day tier changes. Charts and CSV export: part 2 below.

### F20.13 as built (part 2: member revenue, rule return, charts, CSV)

F20 reads orders only through F18's `apps/api/src/orders/loyalty-links.ts` (aggregates over `sales_order`, no order leaves the module). Counted orders are those of F14 §8.3 (placed; not draft, cancelled or expired; origin not reissue); an order is worth its gross total less executed refunds. Amounts are added up in the program's liability currency with the F05 exchange rate in effect now; orders in a currency without a rate are left out and named in `currencies_without_rate`.

- **Overview KPIs (§12.2)**, for the period and the one before: `member_orders` and `member_revenue` (orders a customer placed on or after joining), `total_revenue`, `member_revenue_share` (percent of all orders, guests included), `repeat_rate_members` and `repeat_rate_others`: of the customers who ordered in the period, the percent with at least two orders up to its end. A customer counts as a member when one of the orders of the period was placed as a member; guests are told apart by email. `points_cost` is the points earned at the liability point value.
- **Rule return (§12.10)**: `loyalty_report.rules` (GET `/loyalty/reports/rules`, `loyalty:read`, `read_action`), input `from`, `to` (UTC days, at most 400). Per earn rule with earnings in the period: awards, members, `points` issued (before reversals), `cost` at the liability point value, `orders` and `revenue` influenced, and `revenue_per_cost`. Orders influenced (`attribution`): `order` for points given for an order: those orders; `after_award` for the others (sign-up, review, birthday, …): the orders the member placed within 30 days after an award, each order once per rule. Multiplier and per-unit rules write no ledger entry of their own: the points of the purchase entry above the plain channel rate (with the tier multiplier) are theirs, split evenly when several rules applied, and are taken off the purchase rule, so the points add up to the points earned. One order can be influenced by several rules, so the revenues do not add up.
- **Dashboard:** charts in `apps/admin/src/shared/ui/charts.tsx` (plain SVG and HTML, no package): the overview has points in and out per day, week or month (earned above the line, redeemed and expired below it, with a tooltip per bucket and the numbers as a table), and bars for the top rules, top rewards, members per tier and the referral funnel. Members per tier is a bar list and not the donut of §12.2: tiers are compared, and small shares stay readable. The Reports tab adds the rule return table and the breakage trend.
- **CSV:** the liability, flow, rule return and tier change sections and the members list download what they show as CSV, made in the browser (`apps/admin/src/shared/csv.ts`). `loyalty.export` (F23 job) stays open.

### F20.15 as built

Admin screens in `apps/admin/src/features/loyalty`; routes `…/loyalty` (tab and member filters in the URL), `…/loyalty/setup?step=&template=` (`loyalty:write`) and `…/loyalty/members/$memberId`.

- **Templates and wizard (§12.1):** without a program the Loyalty page shows the four template cards (Simple points, Tiered club, VIP by spend, Start from scratch); a card opens the five-step wizard prefilled by `templateDraft` (client side; `loyalty_setup_from_template` stays with F20.14). Step 1 (basics, enrollment, guest claim, terms) creates the draft program, with the earning, availability and liability defaults of the template; later steps update it with `expected_version`. Step 2 sets the earning basis and the per-channel table (earn per unit, point value, minimum, step, maximum share, the return % badge green ≤ 5 / amber ≤ 10 / red "High cost", warning when the highest channel return is more than twice the lowest) and saves the channels with `loyalty_program_channel.upsert`; step 3 the pending mode and expiry with the warning-day chips (60/30/14/7/1); step 4 the tier settings and ladder (the base tier is fixed at threshold 0; "No tiers" skips it); step 5 a summary, suggested `fixed_amount_off` rewards (5/10/20 in each enabled currency, priced from the point value) and quick rules (signup 100, newsletter 50, review 50), then **Activate** (`backfill_existing_customers` only for automatic enrollment). Activation problems are listed by name and the program stays a draft; rewards and rules already created are not created again. A draft program shows "Continue setup" (step 2). Validation runs in the browser before every call (`program-draft.ts`). Not built: the birthday quick rule (needs F14 `birth_date`).
- **Members list (§12.3):** filters in the URL: status, tier, available balance range, expiring within 7/30/90 days, enrolled and last activity date ranges, has debt, search (name or email, only with `customers:read`), sort (newest, balance, lifetime earned, last activity, enrolled); columns add tier, next expiry and last activity; the name opens the member page. `loyalty_member.list` gained `tier_id` (one tier; `tier_ids` and the lifetime range are not built), `has_debt`, `balance_min/max`, `expiring_within_days`, `enrolled_from/to`, `last_activity_from/to` and sorts `enrolled_at`, `balance_available`, `lifetime_points_earned`, `last_activity_at` (keyset cursors carry the filters). Search asks F14 through the `LoyaltyCustomers.search` port (email or full name, at most 1 000 matches) and answers 422 `customers_read_required` without `customers:read`; the list itself needs only `loyalty:read` (names and emails stay hidden without `customers:read`, as before). `referral.list` gained `referee_customer_id` (the §9.5 "referee" filter) for the member page.
- **Member page (§12.4):** header with status, actions menu (Adjust points, Set tier, Suspend, Reactivate, Opt out, Recalculate balance, Open customer — each by permission and status; `a` opens Adjust points); balance card (available, pending, held, debt, value at the liability point value, pending schedule from the pending lots); tier card (validity, grace, lock, progress to the next non-invite tier, tier history timeline); points history with an entry type filter and a row expander for the calculation (`breakdown`) and the lots a debit took from; the lots table behind a toggle; redemptions with Cancel (reason, points back by choice) and Mark delivered (note); referrals as referrer (codes with counters, friends referred) and as friend. Set tier takes an active tier, a lock date from today to 3 years ahead (BR-F20-43) and a note.
- **Adjust modal (§12.4):** add/remove, points 1–1 000 000, a required reason, note (required, at least 10 characters, for "Other"; public by choice), for additions "available immediately" and expiry in days (1–3 650), for removals "allow negative balance"; the new balance preview and the "only N spendable" message (available less held) are checked before the call.
- **Settings:** the Settings tab adds the §12.1 sections Earning, Availability and expiry, Balances and liability to Basics (guest claim and terms included), each saved on its own with `expected_version`; channels stay as they were.
- Not built: saved views and the F19 profile link. Bulk actions, export and the opt-out choice: part 2 below.

### F20.14 as built (part 1: MCP composites)

The three §9.7 composites are registry operations (contracts `operations/loyalty-composites.ts`, handlers `apps/api/src/loyalty/composites.ts`), so each is an Admin operation and an MCP tool:

- **`loyalty.setup_from_template`** (tool `loyalty_setup_from_template`, POST `/loyalty/setup-from-template`, `loyalty:write`). Templates `simple_points`, `tiered_club`, `vip_spend`, defined in `LOYALTY_SETUP_TEMPLATES` (contracts; the source of truth the §12.1 wizard should move to). Input: `template`, `currency`, `target_return_percent` (default 5), `name`, optional points names, `tier_names` (3, required for templates with tiers) and `channel_ids` (default: every channel in `currency` from F05 `channel.list`, active or not yet). Point value 0.01, earn rate `target_return_percent` points per unit; settings return window pending, 12-month fixed lots with warnings 30/7; tiers 0/1 000/3 000 points (×1, ×1.25, ×1.5, free shipping on the top tier) for `tiered_club`, 0/500/1 000 spend for `vip_spend`; 4 `fixed_amount_off` rewards 5/10/20/50 named by amount and currency code; earn rules signup 100, newsletter 50, review 50 (available at once, named by rule type like the system rule). It runs `loyalty_program.create`, `loyalty_tier.create`, `loyalty_reward.create` and `loyalty_earn_rule.create` in the request transaction (their audit and events), records the template in the program `metadata.setup_template`, and never activates. Called again with the same template it answers the existing program and its ids with `created: false`; another existing program answers LOYALTY_PROGRAM_EXISTS. Names are merchant data supplied by the caller, not server strings (01 §17).
- **`loyalty_program.simulate`** (tool `loyalty_program_simulate`, POST `/loyalty/program/simulate`, `loyalty:read`, read-only). Changes: program `rounding_mode`, `max_points_per_order`, `liability_point_value_amount`; per channel `earn_points_per_unit`, `point_value_amount`; per tier `earn_multiplier`, `threshold_value`. Sample `last_n_days` ≤ 365 (default 90). Source is F20's own purchase earn history (`source: earn_history`): the base entry's breakdown (raw points, channel rate, campaign and tier multipliers) is re-rated, bonus entries stay. F18 `order.list` gives only gross totals, not the earn basis, so it is not used; a program without earnings simulates 0 orders. Output per the §9.2 row plus `est_monthly_cost_*`, `truncated` and `assumptions` codes (`bonus_rules_unchanged`, `channel_by_currency`, `line_overrides_scaled`, `gross_of_reversals`, `tier_points_scaled`). Costs are at the liability point value. Over 50 000 orders only the newest 50 000 are evaluated (`truncated: true`) instead of the async job id.
- **`loyalty_member.explain_balance`** (tool `loyalty_member_explain_balance`, POST `/loyalty/member/explain-balance`, `loyalty:read`, read-only). By `id` or `customer_id`: the member, tier, spendable points (0 while in debt), open lots, pending points by availability day, available points by expiry day, debt and the last 20 ledger entries, each with `explanation { code, params }` (`earn.<rule_type>`, `earn_reversal.<source>`, `redeem`, `redeem_reversal`, `expire`, `adjust.<reason_code>`, `import`, `debt_settlement`) instead of server text; the dashboard or agent words the code.
- Not built: `loyalty.import` / `loyalty.export` (F23 has no import/export job infrastructure yet; AC-F20-24 waits for it), the async simulation job, and the wizard's switch to the backend templates.

### Shop answers and bundles, as built

Added while the shop pages were built (W3.52):

- **`checkout.loyalty_quote` `earn_points`:** the points the checkout would bring if it were paid now, by the same calculation as the order (purchase and first order rules, tier, caps, budgets, tenders that do not earn). Also for a shopper who is not signed in or not a member: then those of a member without a tier. Null when the program is not active, the channel does not earn or the member is not active. F15 passes the presented checkout and its product kinds to F20's port (`CheckoutLoyalty.earnPoints`); the number of the shopper's orders comes from F18's `orders/loyalty-links.ts`.
- **`storefront_referral.me` `welcome`:** what the shopper got for using a friend's code themselves: `status`, `reward` and `voucher_code` (their personal code, which was answered only once before). Null when they used none, and for a referral rejected as `fraud` or `manual`.
- **Bundles earn once:** a bundle's parent line of an order repeats the sum of its component lines (F18 bundle money contract). Earning, reversal and the referral minimum count the component lines only; before, a bundle brought its points twice. With `bundle` in `earn_excluded_product_kinds` the components do not earn either. Points already given are not changed.
- A cart created with its first product already checks early access with the shopper's tier (BR-F20-47).
- `customer.confirm_email_manually` uses the friend's code given at registration, like the shopper's own confirmation.

### F20.14 as built (part 2: bulk points, simulation)

- **`loyalty_points.adjust_bulk`** (POST `/loyalty/points/adjust-bulk`, `loyalty:adjust_points`): `items` (1–100) of the shape of `loyalty_points.adjust`. Every item runs in its own savepoint; the answer lists per item `index`, `ok`, `ledger_entry_id`, `balance_after` or `error { code, field, reason }`, and `succeeded` / `failed`. An item refused leaves the others in place. Above 100 members the dashboard sends several calls.
- **Simulation:** `changes.rules` (≤ 50): per earn rule `is_active`, `points_fixed`, `multiplier`, `points_per_unit_override`. The purchase history is re-rated from the entry's breakdown; entries of a changed rule of another type (sign-up, review, …) are added on both sides. New rules and changed conditions are not simulated. A program without purchase earnings in the period is estimated from F18's orders (`source: order_history`): the gross total of the counted orders per program channel × the channel's earn rate, for all of them as if every customer were a member of the base tier (assumptions `all_orders_earn`, `order_total_as_basis`, `bonus_rules_not_counted`).

### F20.15 as built (part 2: bulk actions, export, cost estimate)

- **Members list (§12.3):** rows have a checkbox and the header selects all loaded rows; the bar above the table offers Adjust points (`loyalty:adjust_points`, one dialog for all, `adjust_bulk` in packs of 100), Set tier and Suspend (`loyalty:write`, one call per member) and Export selected. Members refused are listed with the reason; the others are done. **Export CSV** downloads every member of the current filters (at most 5 000) with `loyalty:export`.
- **Opt out (§9.3):** `loyalty_member.opt_out` takes `expire_balance` (default true). With false the points stay on the member, are not usable while opted out, still expire by their date, and come back on re-enrollment. The dashboard asks for it in the dialog. The shopper's own opt-out always expires the balance.
- **Wizard step 5 (§12.1)** shows the estimated monthly cost of the points from `loyalty_program.simulate` over the last 90 days.

## 16. Build slices

| Slice | Scope | Depends on | Deliverables |
|---|---|---|---|
| **F20.1** Program & member core | `loyalty_program`(+translation), `loyalty_program_channel`, `loyalty_member`, enrollment (auto on `customer.created`, admin, storefront opt-in), program state machine, permissions | F14, F05, F04 | Admin ops §9.2 program/channel, member enroll/suspend/opt_out/get/list; events `loyalty.program.*`, `loyalty.member.*` |
| **F20.2** Ledger, lots & adjustments | `loyalty_points_ledger`, `loyalty_points_lot`, credit/debit (§8.3, §8.5), FIFO, debt, idempotency, `points_adjust` (+bulk, internal for F19), recalculation & nightly reconciliation | F20.1 | Ops ledger/lot list, points_adjust; events `points_adjusted`; AC-05, 06, 22, 23 |
| **F20.3** Purchase earning & reversal | Earn basis, system purchase rule, multipliers (line/campaign/tier placeholder=1), pending modes incl. return-window anchoring, release job, reversal on cancel/refund/return (§8.4), first_order rule, guest claim | F20.2, F18 | AC-01..04, 32; events `points_earned`, `points_available`, `points_reversed` |
| **F20.4** Earn rules engine | `loyalty_earn_rule` CRUD, conditions schema, caps/budgets, signup/newsletter/review/photo_review/birthday/anniversary/social/custom_event handlers, rule preview | F20.3, F19 (consent & tracking events) | AC-18..21; dashboard Earn rules screen |
| **F20.5** Expiry | fixed_lot/inactivity/none, warnings job, expire job, events | F20.2 | AC-12, 13 |
| **F20.6** Tiers | `loyalty_tier`(+translation), `loyalty_tier_history`, qualifying value, incremental upgrade, daily job w/ grace & retention, calendar reset, manual lock, re-evaluation job, tier multiplier in F20.3 calc, F19 system segments | F20.3, F19 `segment.create_system` | AC-14..16; Tiers UI |
| **F20.7** Tier benefits integrations | Free shipping system promotion (F13), early access check (F15), birthday gift, signup bonus on reach | F20.6, F13, F15 | AC-17, 30 |
| **F20.8** Rewards catalog & account redemption | `loyalty_reward`, `loyalty_redemption` (account flows), F13 voucher/gift card/store credit issuance saga, custom fulfilment, cancel/expiry/used tracking | F20.2, F13 | AC-10, 11; Rewards & Redemptions UI |
| **F20.9** Checkout redemption | quote/hold/requote/commit/release, points slider + checkout rewards, refund/cancel restore (§8.10) | F20.8, F15 | AC-07..09 |
| **F20.10** Storefront member API | §9.6 loyalty ops, summary object (also internal `get_summary` for F19), ledger list mine, social claim | F20.5, F20.6, F20.8 | Storefront docs & SDK examples |
| **F20.11** Referral core | `referral_program`, `referral_code`, `referral`, code generation, click tracking, apply at signup/checkout, referee reward on signup, qualification job, rewards, caps, expiry | F20.2, F13, F14, F18 | AC-25, 27, 28 |
| **F20.12** Referral fraud & review | Fraud scoring (§8.11), F19 identity signals, payment fingerprints (F16), disposable domains list, on_hold queue, approve/reject | F20.11, F19, F16 | AC-26; Referral review UI |
| **F20.13** Reporting | Liability, breakdown, tier distribution, overview KPIs | F20.2–F20.11 | AC-29; Overview & Reports UI |
| **F20.14** Import/export & MCP composites | F23 import/export adapters, `loyalty_program_simulate`, `loyalty_setup_from_template`, `loyalty_member_explain_balance` | F20.3, F23 | AC-24 |
| **F20.15** Setup wizard & member UI | Wizard (§12.1), members list/detail, adjust modal, settings pages | F20.1–F20.8 | UI acceptance via ACs |

Parallelization: after F20.2, slices F20.3, F20.5, F20.8 can run in parallel; F20.11 can start after F20.2 (points rewards) with voucher rewards stubbed.

## 17. Open questions

1. **NEW tables** not in registry: `loyalty_program_channel`, `loyalty_points_lot`, `loyalty_tier_history`, plus translation tables `loyalty_program_translation`, `loyalty_tier_translation`, `loyalty_earn_rule_translation`, `loyalty_reward_translation`, `referral_program_translation`. Registry update needed; proposed API prefixes: `loyalty_points_ledger` → `lle`, `loyalty_points_lot` → `llt`, `referral_code` → `rfc`.
2. **F13 contract**: needs `voucher.is_template`, internal ops `voucher_code.issue` (with `value_override`, `min_spend_override`, `source_type`, `source_ref`, idempotency), `voucher_code.deactivate`, `gift_card.issue`, `store_credit.credit`, `promotion.upsert_system` (managed promotions, read-only in UI), AppliedDiscount `source=loyalty` with `source_id = loyalty_redemption.id`. Confirm F13 owner agrees.
3. **F18**: `channel_order_settings.return_window_days` must exist; `order.updated` must carry `customer_id` changes (guest linking) and line changes for edits (E9). Should order edits that *increase* basis award additional points?
4. **F14**: needs `customer.email_verified_at`, `customer.birth_date`, `customer.merged` event, `review.rejected/deleted` events, and `customer.register` accepting `referral_code`.
5. **F15**: must call `loyalty.checkout_quote/hold/requote/commit` and `loyalty.early_access_check`; confirm loyalty applies last within step 4 (after vouchers) and that discountable subtotal excludes previous loyalty discount.
6. **F16**: payment method fingerprint field on `payment_transaction` / `customer_payment_method` required for referral fraud (`same_payment_fingerprint`).
7. **Multi-program** (e.g. separate B2B program) and **paid VIP membership** — out of v1; confirm.
8. **Rule versioning**: purchase points use current rule config with `placed_at` window check (E23). Is snapshotting rules at checkout needed for legal "points promised at checkout" display?
9. **Accounting**: should loyalty liability be posted to accounting integrations (F24) as deferred revenue (IFRS 15)? v1 only reports.
10. **Points expiry on tier downgrade** and **status match** (import tier from competitor programs) — not covered.
