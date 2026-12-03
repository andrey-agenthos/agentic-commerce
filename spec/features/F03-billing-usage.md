# F03 — Billing, Plans, Usage & Quotas

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-03, C-19, C-22**. Where they conflict with this doc, 03 wins.

> **Module:** F03 · **Dashboard:** Organization · **Layer:** 0 (Platform core) · **Status:** Draft v0.1
> Normative references: `01-conventions.md` (tenancy T-1..T-5, money §5, errors §11, events §9, RBAC §10), `02-entity-registry.md` (F03 tables, `org.billing` resource).
> This module bills **the merchant organization for using the platform**. It has nothing to do with shop invoices (F18 `order_invoice`) or shopper payments (F16).

---

## 1. Summary

### 1.1 Purpose
Define how organizations subscribe to platform plans, how usage is metered across all of their stores and environments, how quotas and plan limits are enforced (without ever breaking a merchant's live revenue flow), how the platform invoices and collects money, and what happens when it cannot collect.

### 1.2 In scope
- Plan catalog (Starter, Growth, Scale, Enterprise; **no Free plan**, new organizations get a 14-day trial), prices per currency & interval, add-ons, entitlements (limits + feature flags).
- Pricing models: base fee + metered **orders** or **GMV %**, per-unit overage, add-ons, monthly vs annual (annual = pay 10 months for 12).
- Trials, upgrades, downgrades, proration, downgrade validation, scheduled changes.
- Billing account (legal name, billing emails, address, VAT ID + VIES validation, reverse charge, tax on platform invoices), payment methods (card, SEPA Direct Debit, bank transfer / invoice for Enterprise).
- Platform invoices, invoice lines, credit notes, numbering, PDF, credit grants (promotional, prepaid, goodwill, contract commit).
- Dunning (retry schedule, emails, grace → read-only → suspension → deletion), driving `organization.status` via F02.
- Usage metering pipeline (idempotent raw usage events → aggregated usage records per meter × period × environment), corrections, late events, non-production discounts, cross-region aggregation.
- Quota enforcement: soft warnings at 80 % / 100 %, hard limits (`PLAN_LIMIT_EXCEEDED`), rate-limit tiers, the **never-block list**, trial hard caps, usage alerts & spend caps.
- Enterprise contracts: custom entitlements (`entitlement_override`), committed spend, true-up, net terms.
- Cancellation, reactivation, data export pointers, expiry lifecycle after a trial or cancellation.
- Billing-provider (PSP) integration contract — provider-agnostic, Stripe mapping as example.
- Organization dashboard Billing & Usage UI.

### 1.3 Out of scope
- Merchant ↔ shopper payments (F16), shop invoices (F18), shop taxes (F12).
- The rate-limiter implementation and API gateway (F04 enforces; F03 supplies numbers).
- Organization lifecycle state machine itself (F02 owns `organization.status`; F03 only requests transitions).
- Organization data export file generation (F02/F23 own; F03 links to it).
- Marketplace app billing (merchant pays third-party app vendors) — v2, see Open questions.
- Revenue recognition / accounting exports for the platform operator's own books beyond invoice CSV/JSON export.

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F01 | `user_account` (actor, billing contacts), step-up re-auth (`STEP_UP_REQUIRED`) for sensitive billing ops |
| Requires | F02 | `organization` (+ `status`, `status_reason`), `organization_member` (seat counting), `store`, `environment` (type, region, status), `invitation` (pending invites count as seats), internal ops `organization.set_status`, `environment.set_status`, audit log |
| Requires | F04 | API gateway counts API calls & applies rate limits from F03 entitlements; `mcp_tool_call` for MCP meter; internal event bus |
| Consumed by | F02 | `entitlements.check` for stores, environments, seats, custom roles, custom domains, SSO-related features, audit retention, clone/promotion |
| Consumed by | F01 | `security.sso`, `security.scim`, `security.mfa_enforcement`, `security.ip_allowlist`, `security.session_policy` |
| Consumed by | F04 | `rate_limit.*`, `webhooks.max`, `apps.max`, `api_calls.*`, `mcp_calls.*` |
| Consumed by | F05 / F10 / F07 | `channels.max`, `warehouses.max`, `variants.max` |
| Consumed by | F09 | `storage_gb.included` (+ storage gauge producer) |
| Consumed by | F16 | `payments.live_mode` |
| Consumed by | F18 | `orders` / `gmv` meter producer; `orders.monthly.hard_cap` (trial) |
| Consumed by | F19 | `emails`, `sms_segments`, `push_notifications` producers; `journeys.active.max`, `segments.max`, `automations.enabled`; spend caps on marketing sends |
| Consumed by | F20 | `loyalty.enabled` |
| Consumed by | F25 | Billing banners, staff notifications (quota warnings) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Plan** | A product in the platform catalog (`plan.kind = base`). Exactly one base plan per subscription. |
| **Add-on** | A purchasable extension (`plan.kind = addon`) that increases limits or enables features; may have a quantity. |
| **Plan price** | A concrete price of a plan in one currency, one interval (`month`/`year`) and one pricing model (`orders`, `gmv`, `flat`, `contract`). Prices are versioned; existing subscribers keep their price ("grandfathering") until migrated. |
| **Pricing model** | `orders` = base fee + included orders + per-order overage. `gmv` = base fee + included GMV + % of GMV above it (orders unlimited). `flat` = base fee only (add-ons). `contract` = Enterprise, priced by contract. |
| **Entitlement** | A key → value pair that the platform checks (limit, boolean feature, enum). Effective value = plan + add-ons + overrides. |
| **Meter** | A metered dimension (`usage_meter.key`), e.g. `orders`, `api_calls`. Either a **counter** (summed) or a **gauge** (sampled). |
| **Usage event** | One idempotent usage observation emitted by a producer module. Raw, append-only. |
| **Usage record** | Aggregated quantity of a meter per environment per period (hour / day / billing period). |
| **Included quantity** | Units of a meter covered by the base fee in a billing period. |
| **Overage** | Billable units above included quantity, priced per unit (or per block). |
| **Billing period** | Interval between `current_period_start` and `current_period_end` of a subscription. Usage periods are always **monthly** even for annual plans (annual base fee in advance, usage billed monthly in arrears). |
| **Usage month** | Monthly period anchored at the subscription's billing anchor day, used for metered usage and monthly quotas. |
| **Hard limit** | Entitlement whose exceedance blocks the creating action (`PLAN_LIMIT_EXCEEDED`). |
| **Soft limit** | Exceedance produces warnings + overage billing; nothing is blocked. |
| **Hard cap** | A metered limit that blocks *new* activity once reached (trial only; never blocks in-flight checkouts). |
| **Spend cap** | Merchant-configured ceiling on cappable meters (marketing email/SMS, MCP calls). |
| **High Tide month** | A declared month in which API allowance and API rate limits are ×3 with no API overage (peak season protection). |
| **Credit grant** | Monetary credit applied to invoices (promotional, goodwill, prepaid, contract commit). |
| **Dunning** | Process after a failed payment: retries, reminders, and escalating restrictions. |
| **Billing provider** | External PSP used to vault payment methods and collect money (e.g. Stripe). The platform is the system of record for plans, subscriptions, usage and invoices. |
| **Reverse charge** | EU B2B rule: no VAT charged when the buyer has a valid VAT ID in another EU member state; buyer self-assesses. |
| **VIES** | EU VAT Information Exchange System used to validate VAT IDs. |
| **Billing currency** | Currency of the billing account (EUR or USD in v1); fixed after the first finalized invoice. |

---

## 4. User stories

| # | Persona | Story |
|---|---|---|
| US-F03-01 | Org owner | I can see my current plan, what's included, what I used this month and an estimate of my next invoice. |
| US-F03-02 | Org owner | I can compare plans and upgrade instantly, seeing exactly what I will be charged today (proration) before confirming. |
| US-F03-03 | Org owner | When I downgrade, I am told precisely which resources exceed the new plan's limits and what to do. |
| US-F03-04 | Org owner | I can start a 14-day Growth trial without a card and get reminded before it ends. |
| US-F03-05 | Billing manager | I can maintain legal name, address, billing emails, PO number and VAT ID; valid EU VAT IDs get reverse charge automatically. |
| US-F03-06 | Billing manager | I can add a card or SEPA mandate, set the default, and remove old ones. |
| US-F03-07 | Billing manager | I can list and download invoices and credit notes (PDF), and pay an overdue invoice with another card. |
| US-F03-08 | Billing manager | I receive emails for invoices, failed payments, expiring cards and upcoming renewals. |
| US-F03-09 | Developer | I can see API and MCP call usage per environment and get alerted at 80 %. |
| US-F03-10 | Org admin | I can set a monthly spend cap for marketing SMS so a misconfigured journey cannot run up costs. |
| US-F03-11 | Merchant (any) | My checkout never stops working because of quotas; I am billed overage instead. |
| US-F03-12 | Org owner | I can declare November a High Tide month so Black Friday API traffic is not throttled or charged as overage. |
| US-F03-13 | Org owner | I can cancel at the end of the period, export my data and invoices, and reactivate before the period ends. |
| US-F03-14 | Enterprise customer | I am billed per contract (net 30, bank transfer) with custom limits and a committed spend that draws down. |
| US-F03-15 | Platform finance admin | I can create overrides, credit grants, credit notes, void invoices and pause dunning for a specific org. |
| US-F03-16 | Platform support | I can see an org's billing state (dunning stage, last payment error) to help a customer. |
| US-F03-17 | AI agent via MCP | I can read quotas and usage (`quota_list`, `usage_summary`) before running a bulk operation so I don't hit limits. |
| US-F03-18 | Store admin (any module) | When I hit a hard limit, the error tells me the limit, my current usage and which plan lifts it. |

---

## 5. Data model

Scope legend per registry: **G** global, **O** organization-scoped (`organization_id NOT NULL`). F03 has **no environment-scoped (E) tables**: billing data lives in the global control-plane database. Usage events originate in regional data planes and are shipped to the control plane; they carry **no personal data** (counts and IDs only), which is the explicit T-4 exception "platform-level billing aggregates" (01 §1).

"＋ standard columns" = `id, created_at, updated_at, created_by actor_ref, updated_by actor_ref, version, metadata, private_metadata` (01 §4) **without** `environment_id`. Append-only tables list their columns explicitly.

### 5.1 `plan` (G, prefix `pln`)
Catalog of base plans **and** add-ons.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| key | text | N | | UNIQUE, `^[a-z0-9_]{2,64}$` | Stable key: `starter`, `growth`, `scale`, `enterprise`, `addon_extra_store`, … |
| kind | enum(base\|addon) | N | `base` | | Add-ons are plans with `kind = addon` |
| name | text | N | | ≤ 80 | Display name ("Growth") |
| tagline | text | Y | | ≤ 160 | Shown on compare page |
| description | text | Y | | ≤ 2000 | Markdown |
| tier_rank | smallint | N | 0 | 0–100 | Ordering for upgrade/downgrade direction (higher = bigger). Starter 10, Growth 20, Scale 30, Enterprise 40. Add-ons 0 |
| is_public | boolean | N | true | | Visible on compare page / `plan.list` |
| is_self_serve | boolean | N | true | | False ⇒ "Contact sales" (Enterprise) |
| is_active | boolean | N | true | | Inactive plans cannot be newly subscribed; existing subscriptions keep working |
| trial_days | smallint | N | 0 | 0–60 | Trial length when this plan is trialed; 0 = not trialable |
| allowed_pricing_models | text[] | N | `'{flat}'` | each ∈ (flat, orders, gmv, contract) | |
| addon_compatible_plan_keys | text[] | N | `'{}'` | only for `kind = addon` | Base plans on which the add-on may be bought |
| addon_max_quantity | integer | Y | | ≥ 1 | NULL = 1 (non-quantity add-on) |
| sort | integer | N | 0 | | Display order |

Indexes: `UNIQUE(key)`; `(kind, is_active, sort)`.

### 5.2 `plan_price` (G, prefix `ppr`)
A purchasable price for a plan. Immutable once any subscription references it (create a new version instead).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| plan_id | uuid | N | | FK → plan.id | |
| currency | char(3) | N | | ∈ billing currencies (`EUR`, `USD`) | |
| interval | enum(month\|year) | N | | | Base-fee interval |
| pricing_model | enum(flat\|orders\|gmv\|contract) | N | | ∈ plan.allowed_pricing_models | |
| base_amount | numeric(19,4) | N | 0 | ≥ 0 | Base fee per interval (annual = 10 × monthly) |
| unit_label | text | Y | | | For add-ons with quantity ("per store") |
| price_version | integer | N | 1 | | Increments per new price of same (plan, currency, interval, model) |
| is_default | boolean | N | false | partial UNIQUE (plan_id, currency, interval, pricing_model) WHERE is_default AND is_active | The price used for new subscriptions |
| is_active | boolean | N | true | | |
| available_from | timestamptz | N | now() | | |
| available_until | timestamptz | Y | | | After this, not purchasable (grandfathered subscribers keep it) |
| provider_price_ref | text | Y | | | Optional mirror ID in billing provider |

Indexes: `(plan_id, currency, interval, pricing_model, is_active)`.

### 5.3 `plan_price_meter_rate` (G, no prefix) — **NEW — not in registry**
Included quantities and overage rates for metered dimensions per plan price.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| plan_price_id | uuid | N | | FK → plan_price.id ON DELETE CASCADE | |
| meter_key | text | N | | FK → usage_meter.key | |
| included_quantity | numeric(20,4) | N | 0 | ≥ 0 | Per usage month (for `gmv`: amount in billing currency) |
| overage_mode | enum(none\|per_unit\|per_block\|percent\|tiered\|hard_cap) | N | `none` | | `none` = included only (beyond: soft warn, no charge — used for gauges), `hard_cap` = trial hard cap |
| unit_amount | numeric(19,6) | Y | | ≥ 0 | Price per unit (per_unit) or per block |
| block_size | integer | Y | | ≥ 1 | e.g. 100 000 for API calls (per_block) |
| percent_rate | numeric(7,4) | Y | | 0–100 | For `gmv` (% of GMV above included) |
| tiers | jsonb | Y | | JSON schema below | For `tiered` |
| non_production_factor | numeric(5,4) | Y | | 0–1 | Overrides `usage_meter.non_production_factor` |
| created_at | timestamptz | N | now() | | |

Unique: `(plan_price_id, meter_key)`.

`tiers` schema (graduated):
```json
[ { "up_to": 10000, "unit_amount": "0.10" }, { "up_to": 50000, "unit_amount": "0.08" }, { "up_to": null, "unit_amount": "0.05" } ]
```

### 5.4 `plan_entitlement` (G, no prefix)
Entitlement values per plan (base) or deltas per add-on.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| plan_id | uuid | N | | FK → plan.id ON DELETE CASCADE | |
| key | text | N | | ∈ entitlement key registry (§5.15) | |
| value_type | enum(int\|bool\|enum\|decimal) | N | | must match key registry | |
| int_value | bigint | Y | | ≥ 0 | NULL with `is_unlimited` |
| decimal_value | numeric(19,4) | Y | | | |
| bool_value | boolean | Y | | | |
| enum_value | text | Y | | ∈ allowed enum values of key | |
| is_unlimited | boolean | N | false | | Only for int keys |
| combine | enum(set\|add\|or\|max) | N | `set` | base plans: `set`; add-ons: `add` (int, × quantity), `or` (bool), `max` (enum by order) | How an add-on combines with base value |
| created_at / updated_at | timestamptz | N | now() | | |

Unique: `(plan_id, key)`. Check: exactly one of value columns non-null, or `is_unlimited = true`.

### 5.5 `billing_account` (O, prefix `bac`)
1:1 with organization. Created together with the organization (F02 `organization.created` consumer) using the owner's email as billing email.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id, UNIQUE | |
| legal_name | text | Y | | ≤ 200; required before first paid invoice | Printed on invoices |
| billing_email | citext | N | | RFC 5322, ≤ 254 | Primary invoice recipient |
| billing_email_cc | citext[] | N | `'{}'` | ≤ 5 addresses | Additional recipients |
| address | jsonb | Y | | Address VO (01 §5.1) without `phone`/`validation_status`; required before first paid invoice | Printed on invoices; drives tax |
| country | char(2) | Y | | FK → country.code; = address.country | Denormalized for tax queries |
| vat_id | text | Y | | normalized uppercase, no spaces, ≤ 32, country-specific regex | e.g. `PL5252248481` |
| vat_id_status | enum(none\|unverified\|valid\|invalid\|unavailable) | N | `none` | | `unavailable` = VIES down (retry) |
| vat_id_validated_at | timestamptz | Y | | | |
| vat_id_consultation_ref | text | Y | | | VIES request identifier (proof for reverse charge) |
| vat_id_registered_name | text | Y | | | Name returned by VIES |
| tax_treatment | enum(auto\|exempt) | N | `auto` | `exempt` only by platform admin with certificate | |
| tax_exemption_note | text | Y | | ≤ 500 | |
| currency | char(3) | N | `EUR` | ∈ (EUR, USD); immutable once `has_finalized_invoice` | |
| has_finalized_invoice | boolean | N | false | | Locks currency |
| invoice_language | text | N | `en` | ∈ (en, de, pl, fr, es) | Invoice PDF & email language |
| po_number | text | Y | | ≤ 64 | Printed on invoices |
| invoice_memo | text | Y | | ≤ 500 | Custom footer note on invoices |
| collection_method | enum(charge_automatically\|send_invoice) | N | `charge_automatically` | `send_invoice` only via contract | |
| net_terms_days | smallint | N | 0 | 0, 15, 30, 45, 60 | Due date offset for `send_invoice` |
| default_payment_method_id | uuid | Y | | FK → billing_payment_method.id | |
| provider | text | N | `stripe` | | Billing provider adapter key |
| provider_customer_ref | text | Y | | UNIQUE (provider, ref) | |
| credit_balance_amount | numeric(19,4) | N | 0 | ≥ 0 | Cached sum of remaining credit grants (display) |
| trial_used_at | timestamptz | Y | | | One trial per org (BR-F03-20) |

Indexes: `UNIQUE(organization_id)`; `(provider, provider_customer_ref)`; `(vat_id_status) WHERE vat_id IS NOT NULL`.

### 5.6 `billing_payment_method` (O, prefix `bpm`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| billing_account_id | uuid | N | | FK → billing_account.id | |
| type | enum(card\|sepa_debit\|bank_transfer) | N | | `bank_transfer` only with `collection_method = send_invoice` | |
| status | enum(pending_verification\|active\|expiring\|expired\|failed\|detached) | N | `pending_verification` | | See §7.4 |
| provider_ref | text | Y | | UNIQUE when not null | Vault token (e.g. `pm_…`); NULL for bank_transfer |
| fingerprint | text | Y | | | Provider card/IBAN fingerprint (trial-abuse & dedupe) |
| card_brand | text | Y | | visa, mastercard, amex, … | |
| card_last4 | char(4) | Y | | | |
| card_exp_month | smallint | Y | | 1–12 | |
| card_exp_year | smallint | Y | | | |
| card_funding | enum(credit\|debit\|prepaid\|unknown) | Y | | | |
| holder_name | text | Y | | ≤ 200 | |
| sepa_iban_last4 | char(4) | Y | | | |
| sepa_bank_code | text | Y | | | |
| sepa_mandate_ref | text | Y | | | Mandate reference (shown in PDF & pre-notification) |
| sepa_mandate_accepted_at | timestamptz | Y | | | |
| country | char(2) | Y | | | Card/IBAN country |
| is_default | boolean | N | false | partial UNIQUE (billing_account_id) WHERE is_default AND status IN (active, expiring) | |
| last_failure_code | text | Y | | | Normalized decline code (§9.6) |
| last_failure_at | timestamptz | Y | | | |
| detached_at | timestamptz | Y | | | |

Indexes: `(billing_account_id, status)`; `(fingerprint)`.
PANs, CVCs and full IBANs are **never** stored or transmitted through platform servers (collected by provider-hosted fields).

### 5.7 `subscription` (O, prefix `sub`)
Every organization always has **exactly one non-ended subscription** (a 14-day trial of the plan chosen at sign-up, Starter by default, for new organizations).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id; partial UNIQUE WHERE status ≠ 'ended' | |
| billing_account_id | uuid | N | | FK → billing_account.id | |
| plan_id | uuid | N | | FK → plan.id (kind = base) | |
| plan_price_id | uuid | N | | FK → plan_price.id | |
| pricing_model | enum(flat\|orders\|gmv\|contract) | N | | = plan_price.pricing_model | |
| interval | enum(month\|year) | N | | | |
| currency | char(3) | N | | = billing_account.currency | |
| status | enum(incomplete\|trialing\|active\|past_due\|unpaid\|expired\|canceled\|ended) | N | | | See §7.1 |
| billing_anchor_at | timestamptz | N | | | Anchor for period computation (UTC) |
| current_period_start | timestamptz | N | | | Base-fee period |
| current_period_end | timestamptz | N | | | |
| usage_period_start | timestamptz | N | | | Current usage month |
| usage_period_end | timestamptz | N | | | |
| trial_plan_id | uuid | Y | | FK → plan.id | Plan being trialed (subscription.plan_id stays the pre-trial plan) |
| trial_start | timestamptz | Y | | | |
| trial_end | timestamptz | Y | | | |
| cancel_at_period_end | boolean | N | false | | |
| canceled_at | timestamptz | Y | | | When cancellation was requested |
| cancellation_reason | enum(too_expensive\|missing_features\|switched_service\|unused\|technical_issues\|customer_service\|temporary\|other) | Y | | | |
| cancellation_feedback | text | Y | | ≤ 2000 | |
| ended_at | timestamptz | Y | | | |
| scheduled_change | jsonb | Y | | schema below | Pending change applied at period end (downgrade, interval change) |
| high_tide_month_start | timestamptz | Y | | | Declared High Tide usage month (if any, current or future) |
| high_tide_used | jsonb | N | `'[]'` | | List of usage-month starts used in rolling 12 months |
| is_contract | boolean | N | false | | Enterprise contract |
| contract_reference | text | Y | | ≤ 64 | e.g. MSA number |
| contract_starts_on | date | Y | | | |
| contract_ends_on | date | Y | | | |
| committed_spend_amount | numeric(19,4) | Y | | ≥ 0 | Total commitment over contract |
| auto_renew | boolean | N | true | | Annual/contract renewal |
| collection_method | enum(charge_automatically\|send_invoice) | N | `charge_automatically` | | Copied from billing account at creation |
| dunning_case_id | uuid | Y | | FK → dunning_case.id | Open dunning case |
| provider_subscription_ref | text | Y | | | Only if adapter mirrors subscriptions |

`scheduled_change` schema:
```json
{
  "effective_at": "2027-01-01T00:00:00Z",
  "plan_key": "starter",
  "plan_price_id": "ppr_…",
  "pricing_model": "orders",
  "interval": "month",
  "addons": [ { "plan_key": "addon_seat_pack_5", "quantity": 1 } ],
  "requested_by": { "type": "user", "id": "usr_…" },
  "requested_at": "2026-12-10T09:12:00Z",
  "reason": "downgrade"
}
```

Indexes: `UNIQUE(organization_id) WHERE status <> 'ended'`; `(status, current_period_end)` (renewal scheduler); `(trial_end) WHERE status = 'trialing'`; `(usage_period_end)`.

### 5.8 `subscription_item` (O, prefix `sbi`)
Billable components of a subscription. Rebuilt on every plan change (old items get `ended_at`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| subscription_id | uuid | N | | FK → subscription.id | |
| kind | enum(base\|addon\|metered) | N | | | |
| plan_id | uuid | Y | | FK → plan.id | base plan or add-on plan |
| plan_price_id | uuid | Y | | FK → plan_price.id | |
| meter_key | text | Y | | FK → usage_meter.key; required for `metered` | |
| quantity | integer | N | 1 | ≥ 1 | Add-on quantity |
| unit_amount | numeric(19,4) | N | 0 | | Snapshot of price at purchase (base/add-on) |
| rate_snapshot | jsonb | Y | | copy of plan_price_meter_rate row | For metered items: included/overage terms locked for the subscription |
| starts_at | timestamptz | N | | | |
| ends_at | timestamptz | Y | | | NULL = current |
| provider_item_ref | text | Y | | | |

Indexes: `(subscription_id) WHERE ends_at IS NULL`; `(organization_id, kind)`.

### 5.9 `usage_meter` (G, prefix `umt`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| key | text | N | | UNIQUE, `^[a-z0-9_]+$` | `orders`, `gmv`, `api_calls`, `mcp_calls`, `emails`, `sms_segments`, `push_notifications`, `storage_gb`, `environments`, `staff_seats`, `active_journeys` |
| name | text | N | | | "Orders" |
| unit | text | N | | | `order`, `money`, `call`, `email`, `segment`, `notification`, `gb`, `environment`, `seat`, `journey` |
| kind | enum(counter\|gauge) | N | | | |
| aggregation | enum(sum\|max\|avg_of_daily_max\|last) | N | | counter ⇒ sum | How a usage month is computed |
| producer_module | text | N | | F04, F09, F18, F19, F02 | |
| is_billable | boolean | N | true | | Gauges `environments`, `staff_seats`, `active_journeys` are informational (enforced as limits) |
| allows_negative | boolean | N | false | | `gmv` true (refund corrections) |
| non_production_factor | numeric(5,4) | N | 0 | 0–1 | Multiplier applied to non-production environment usage for billing & quota (0 = free) |
| entitlement_key | text | Y | | | Linked included/limit key (e.g. `api_calls.monthly.included`) |
| display_decimals | smallint | N | 0 | | |
| sort | integer | N | 0 | | |
| is_active | boolean | N | true | | |

Seeded meters — see §5.16.

### 5.10 `usage_event` (O, no prefix, partitioned monthly by `occurred_at`) — **NEW — not in registry**
Raw idempotent usage observations. Append-only. Retention 13 months.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK (with occurred_at) | |
| organization_id | uuid | N | | FK → organization.id | |
| store_id | uuid | Y | | FK → store.id | NULL for org-level gauges |
| environment_id | uuid | Y | | FK → environment.id | NULL for org-level gauges (seats) |
| environment_type | enum(production\|staging\|development\|sandbox) | Y | | | Snapshot (billing factor) |
| region | text | Y | | | Source region |
| meter_key | text | N | | FK → usage_meter.key | |
| quantity | numeric(20,4) | N | | ≠ 0; < 0 only if meter.allows_negative or is_correction | For `gmv` expressed in `currency` |
| currency | char(3) | Y | | required for `gmv` | Original currency |
| quantity_billing_currency | numeric(20,4) | Y | | | `gmv` converted at daily rate (§8.6) |
| occurred_at | timestamptz | N | | ≤ received_at + 5 min (clock skew) | |
| received_at | timestamptz | N | now() | | |
| idempotency_key | text | N | | ≤ 200 | e.g. `order.created:ord_…` |
| source | text | N | | ≤ 64 | Producer: `f18.order`, `f04.gateway`, … |
| dimensions | jsonb | N | `'{}'` | ≤ 2 KB, no PII | e.g. `{"channel_id":"chn_…","api":"storefront","email_category":"marketing","sms_country":"PL"}` |
| is_correction | boolean | N | false | | |
| corrects_idempotency_key | text | Y | | required if is_correction | |
| attributed_usage_period_start | timestamptz | Y | | | Set by aggregator (may differ from occurred_at for late events) |
| aggregated_at | timestamptz | Y | | | NULL = pending aggregation |

Indexes: `UNIQUE(organization_id, meter_key, idempotency_key)` (enforced via a non-partitioned dedupe table or hash-partitioned unique index — implementation note); `(aggregated_at) WHERE aggregated_at IS NULL`; `(organization_id, meter_key, occurred_at)`.

### 5.11 `usage_record` (O, no prefix, partitioned monthly by `period_start`)
Aggregates. One row per (org, meter, environment, period_kind, period_start). Upserted by the aggregator.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| subscription_id | uuid | Y | | FK → subscription.id | Subscription active at period start |
| meter_id | uuid | N | | FK → usage_meter.id | |
| meter_key | text | N | | | Denormalized |
| store_id | uuid | Y | | FK → store.id | |
| environment_id | uuid | Y | | FK → environment.id | NULL = org-level row |
| environment_type | enum(production\|staging\|development\|sandbox) | Y | | | |
| period_kind | enum(hour\|day\|usage_month) | N | | | |
| period_start | timestamptz | N | | | |
| period_end | timestamptz | N | | | |
| quantity | numeric(20,4) | N | 0 | | Raw aggregated quantity |
| billable_quantity | numeric(20,4) | N | 0 | | quantity × non_production_factor (prod factor = 1) |
| peak_quantity | numeric(20,4) | Y | | | Gauges: max sample in period |
| event_count | bigint | N | 0 | | |
| last_event_at | timestamptz | Y | | | |
| is_final | boolean | N | false | | True once invoiced (usage_month) |
| updated_at | timestamptz | N | now() | | |

Indexes: `UNIQUE(organization_id, meter_key, COALESCE(environment_id, '00000000-…'), period_kind, period_start)`; `(organization_id, period_kind, period_start)`; `(meter_key, period_kind, period_start)` (platform analytics).

### 5.12 `entitlement_override` (O, no prefix)
Per-organization custom entitlement values (Enterprise contracts, support exceptions, grandfathering).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| key | text | N | | ∈ entitlement key registry | |
| value_type | enum(int\|bool\|enum\|decimal) | N | | | |
| int_value | bigint | Y | | | |
| decimal_value | numeric(19,4) | Y | | | |
| bool_value | boolean | Y | | | |
| enum_value | text | Y | | | |
| is_unlimited | boolean | N | false | | |
| mode | enum(replace\|add) | N | `replace` | | `add` = increment on top of plan+add-ons |
| source | enum(contract\|support\|promotion\|grandfather\|incident) | N | | | |
| reason | text | N | | ≤ 500 | Mandatory justification |
| starts_at | timestamptz | N | now() | | |
| expires_at | timestamptz | Y | | > starts_at | NULL = no expiry |
| revoked_at | timestamptz | Y | | | |

Indexes: `(organization_id, key) WHERE revoked_at IS NULL`; at most one active `replace` override per (org, key) at a time (exclusion constraint on time range).

### 5.13 `billing_invoice` (O, prefix `bin`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| billing_account_id | uuid | N | | FK → billing_account.id | |
| subscription_id | uuid | Y | | FK → subscription.id | NULL for one-off (prepaid credit purchase) |
| number | text | Y | | UNIQUE when not null; format `INV-YYYY-NNNNNN` | Assigned at finalization (gapless) |
| kind | enum(subscription_cycle\|subscription_change\|one_off\|true_up\|final) | N | | | |
| status | enum(draft\|open\|paid\|void\|uncollectible) | N | `draft` | | §7.2 |
| currency | char(3) | N | | | |
| period_start | timestamptz | Y | | | Covered period (base) |
| period_end | timestamptz | Y | | | |
| usage_period_start | timestamptz | Y | | | Usage month billed in arrears |
| usage_period_end | timestamptz | Y | | | |
| subtotal_amount | numeric(19,4) | N | 0 | | Σ line amounts before credits |
| credits_applied_amount | numeric(19,4) | N | 0 | ≥ 0 | Σ credit lines (pre-tax) |
| taxable_amount | numeric(19,4) | N | 0 | | subtotal − credits |
| tax_treatment | enum(standard\|reverse_charge\|exempt\|outside_scope) | N | `standard` | | |
| tax_rate | numeric(7,4) | N | 0 | | Applied rate (single-rate invoices) |
| tax_amount | numeric(19,4) | N | 0 | | |
| tax_note | text | Y | | | e.g. "Reverse charge — Article 196 Council Directive 2006/112/EC" |
| total_amount | numeric(19,4) | N | 0 | ≥ 0 | taxable + tax |
| amount_paid | numeric(19,4) | N | 0 | | |
| amount_remaining | numeric(19,4) | N | 0 | | total − paid − credited by credit notes |
| issued_at | timestamptz | Y | | | Finalization time |
| due_at | timestamptz | Y | | | issued_at (+ net terms) |
| paid_at | timestamptz | Y | | | |
| voided_at | timestamptz | Y | | | |
| marked_uncollectible_at | timestamptz | Y | | | |
| collection_method | enum(charge_automatically\|send_invoice) | N | | | |
| payment_method_id | uuid | Y | | FK → billing_payment_method.id | Method used/attempted |
| attempt_count | smallint | N | 0 | | Collection attempts |
| next_attempt_at | timestamptz | Y | | | Dunning scheduler |
| last_payment_error | jsonb | Y | | `{code, decline_code, message, at}` | |
| provider_payment_ref | text | Y | | | e.g. PaymentIntent id |
| seller_snapshot | jsonb | N | | | Platform legal entity (name, address, VAT ID, bank details) at issue time |
| buyer_snapshot | jsonb | Y | | | legal_name, address, vat_id, vat_id_status, po_number at finalization |
| pdf_storage_key | text | Y | | | Generated PDF (control-plane object storage) |
| hosted_url_token | text | Y | | UNIQUE | Token for public hosted invoice page (unguessable, 32 bytes) |
| memo | text | Y | | ≤ 500 | |
| finalize_after | timestamptz | Y | | | Drafts auto-finalize after usage grace (§8.7) |

Indexes: `UNIQUE(number)`; `(organization_id, issued_at DESC)`; `(status, next_attempt_at)`; `(status, finalize_after) WHERE status = 'draft'`; `(status, due_at) WHERE status = 'open'`.

### 5.14 `billing_invoice_line` (O, no prefix)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| invoice_id | uuid | N | | FK → billing_invoice.id ON DELETE CASCADE (drafts only) | |
| kind | enum(base\|addon\|overage\|proration\|credit\|adjustment\|one_off\|true_up\|prior_period_usage) | N | | | |
| description | text | N | | ≤ 300 | Rendered in invoice language |
| plan_id | uuid | Y | | FK → plan.id | |
| subscription_item_id | uuid | Y | | FK → subscription_item.id | |
| meter_key | text | Y | | | For overage lines |
| credit_grant_id | uuid | Y | | FK → credit_grant.id | For credit lines |
| quantity | numeric(20,4) | N | 1 | | |
| unit_amount | numeric(19,6) | N | 0 | | |
| amount | numeric(19,4) | N | | | Negative for credit/proration-credit lines; rounded to currency minor unit |
| period_start | timestamptz | Y | | | |
| period_end | timestamptz | Y | | | |
| is_proration | boolean | N | false | | |
| usage_breakdown | jsonb | Y | | `[{store_id, environment_id, environment_type, quantity, billable_quantity}]` | Per-environment detail for overage lines |
| tax_amount | numeric(19,4) | N | 0 | | Line tax (allocated) |
| sort | integer | N | 0 | | |

Indexes: `(invoice_id, sort)`.

### 5.15 Entitlement key registry (static, code-defined; not a table)

| Key | Type | Unit / values | Enforcement | Checked by |
|---|---|---|---|---|
| stores.max | int | stores per org | hard (create) | F02 |
| environments.non_production_per_store.max | int | per store | hard | F02 |
| staff_seats.max | int | active members + pending invitations | hard (invite/JIT/SCIM provision) | F02/F01 |
| custom_roles.enabled | bool | | feature | F02 |
| custom_roles.max | int | per org | hard | F02 |
| channel_restricted_roles.enabled | bool | | feature | F02 |
| channels.max | int | per environment | hard | F05 |
| warehouses.max | int | per environment | hard | F10 |
| variants.max | int | per environment (non-deleted) | hard | F07, F23 |
| orders.monthly.included | int | per usage month (prod) | metered | F03 |
| orders.monthly.hard_cap | int | trial only | hard cap at checkout creation | F15 |
| gmv.monthly.included | decimal | billing currency | metered | F03 |
| api_calls.monthly.included | int | | metered | F03 |
| api_calls.per_gmv_unit | int | calls per 1 unit GMV (gmv model) | metered | F03 |
| api_calls.high_tide_months_per_year | int | | feature | F03 |
| mcp_calls.monthly.included | int | | metered (+ spend cap) | F03/F04 |
| emails.monthly.included | int | | metered (+ spend cap marketing) | F19 |
| sms.monthly.included | int | segments | metered (+ spend cap marketing) | F19 |
| sms.enabled | bool | | feature | F19 |
| push.monthly.included | int | | metered | F19 |
| storage_gb.included | int | GB-month | metered | F09 |
| journeys.active.max | int | per environment (status live) | hard (publish) | F19 |
| segments.max | int | per environment | hard | F19 |
| automations.enabled | bool | | feature | F19 |
| loyalty.enabled | bool | | feature | F20 |
| webhooks.max | int | per environment | hard | F04 |
| apps.max | int | per environment (installed) | hard | F04 |
| custom_domains.max | int | per org | hard | F02 |
| audit_log.retention_days | int | | retention | F02 |
| audit_log.export | bool | | feature | F02 |
| audit_log.streaming | bool | | feature | F02 |
| backups.retention_days | int | | retention | F02 |
| environments.clone | bool | | feature | F02 |
| environments.config_promotion | bool | | feature | F02 |
| environments.data_residency_choice | bool | access to non-default regions | feature | F02 |
| environments.inactivity_suspend_days | int | NULL = never | lifecycle | F03 → F02 |
| security.mfa_enforcement | bool | | feature | F01/F02 |
| security.sso | bool | | feature | F01 |
| security.scim | bool | | feature | F01 |
| security.ip_allowlist | bool | | feature | F01/F02 |
| security.session_policy | bool | | feature | F01/F02 |
| support_access.enabled | bool | | feature | F01 |
| payments.live_mode | bool | live PSP mode in production envs | feature | F16 |
| rate_limit.admin_api.rps | int | per environment, sustained | throttle | F04 |
| rate_limit.storefront_api.rps | int | per environment, sustained | throttle | F04 |
| rate_limit.burst_multiplier | decimal | token-bucket burst | throttle | F04 |
| support.level | enum | community \| email \| priority \| dedicated | info | — |
| sla.uptime | enum | none \| 99.5 \| 99.9 \| 99.95 | info | — |

### 5.16 Seeded meters

| key | kind | aggregation | unit | producer | non_production_factor | billable | entitlement |
|---|---|---|---|---|---|---|---|
| orders | counter | sum | order | F18 `order.created` (origin ∈ checkout, draft, api; excludes import, reissue) | 0 | ✔ | orders.monthly.included |
| gmv | counter | sum (net of refunds, floored at 0 per month) | money | F18 `order.paid` (+), `order.refunded` (−) | 0 | ✔ (gmv model) | gmv.monthly.included |
| api_calls | counter | sum | call | F04 gateway (Admin + Storefront, excl. dashboard-originated session calls & health checks) | 0 | ✔ | api_calls.monthly.included |
| mcp_calls | counter | sum | call | F04 `mcp_tool_call` | 0.1 | ✔ | mcp_calls.monthly.included |
| emails | counter | sum | email | F19 `message.sent` channel=email **sent through the platform's managed sender only** (merchant's own SMTP/SES/Postmark sends are never metered or charged; excludes platform auth emails) | 1 (non-prod sends restricted to allow-list) | ✔ | emails.monthly.included |
| sms_segments | counter | sum | segment | F19 `message.sent` channel=sms **sent through the platform's managed SMS provider only** (merchant's own Twilio/Infobip account is never metered or charged) | 1 | ✔ | sms.monthly.included |
| push_notifications | counter | sum | notification | F19 channel=push | 1 | ✔ | push.monthly.included |
| storage_gb | gauge | avg_of_daily_max | gb | F09 hourly sample of bytes / 1024³ | 0.5 | ✔ | storage_gb.included |
| environments | gauge | max | environment | F02 | — | ✗ | environments.non_production_per_store.max |
| staff_seats | gauge | max | seat | F02 | — | ✗ | staff_seats.max |
| active_journeys | gauge | max | journey | F19 | — | ✗ | journeys.active.max |

API calls made by the dashboard on behalf of a logged-in user (session-authenticated, `X-Client: dashboard`) are **not** metered (they are still rate-limited). MCP calls also count as `mcp_calls` but **not** as `api_calls` (no double counting).

### 5.17 `credit_grant` (O, prefix `crg`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| billing_account_id | uuid | N | | FK → billing_account.id | |
| kind | enum(promotional\|goodwill\|prepaid\|contract_commit\|proration\|referral) | N | | | |
| currency | char(3) | N | | = billing_account.currency | |
| original_amount | numeric(19,4) | N | | > 0 | |
| remaining_amount | numeric(19,4) | N | | 0 ≤ x ≤ original | Decremented on invoice finalization |
| applies_to | enum(all\|base\|usage) | N | `all` | | Which invoice line kinds it can cover |
| meter_keys | text[] | N | `'{}'` | | If non-empty, only overage lines of these meters (e.g. SMS prepaid pack) |
| priority | smallint | N | 50 | 0–100 | Lower = applied first (tie-break after expiry) |
| starts_at | timestamptz | N | now() | | |
| expires_at | timestamptz | Y | | | |
| voided_at | timestamptz | Y | | | |
| void_reason | text | Y | | | |
| reason | text | N | | ≤ 500 | |
| purchase_invoice_id | uuid | Y | | FK → billing_invoice.id | For `prepaid` |
| source_credit_note_id | uuid | Y | | FK → billing_credit_note.id | When a credit note is issued as account credit |
| granted_by | actor_ref | N | | | Platform admin / system |

Indexes: `(organization_id, expires_at) WHERE remaining_amount > 0 AND voided_at IS NULL`.

### 5.18 `billing_credit_note` (O, prefix `bcn`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| invoice_id | uuid | N | | FK → billing_invoice.id (status open/paid) | Credited invoice |
| number | text | N | | UNIQUE, `CN-YYYY-NNNNNN` | Gapless |
| status | enum(issued\|void) | N | `issued` | | |
| reason | enum(duplicate\|service_issue\|order_change\|pricing_error\|goodwill\|fraudulent\|other) | N | | | |
| memo | text | Y | | ≤ 500 | |
| currency | char(3) | N | | | |
| subtotal_amount | numeric(19,4) | N | | > 0 | |
| tax_amount | numeric(19,4) | N | 0 | | Proportional to invoice tax |
| total_amount | numeric(19,4) | N | | ≤ invoice.total − Σ prior credit notes | |
| settlement | enum(refund\|account_credit\|reduce_amount_due) | N | | | refund → provider refund; account_credit → new credit_grant; reduce → lowers amount_remaining of open invoice |
| refund_provider_ref | text | Y | | | |
| lines | jsonb | N | | `[{invoice_line_id, description, quantity, amount, tax_amount}]` | |
| pdf_storage_key | text | Y | | | |
| issued_at | timestamptz | N | now() | | |

### 5.19 `usage_alert` (O, prefix `ual`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id | |
| is_system | boolean | N | false | | System alerts (80 %/100 % of every limit) cannot be deleted, only muted |
| target_type | enum(meter\|entitlement\|spend) | N | | | `spend` = estimated invoice total |
| meter_key | text | Y | | required if target_type = meter | |
| entitlement_key | text | Y | | required if target_type = entitlement | Count limits (stores, seats…) |
| environment_id | uuid | Y | | FK → environment.id | Scope to one environment (meter alerts only) |
| threshold_type | enum(percent_of_included\|absolute) | N | | `spend` ⇒ absolute | |
| threshold_value | numeric(20,4) | N | | percent 1–1000, absolute > 0 | |
| action | enum(notify\|cap) | N | `notify` | `cap` only for cappable meters: emails, sms_segments, push_notifications, mcp_calls | |
| notify_billing_contacts | boolean | N | true | | billing_email + cc |
| notify_user_ids | uuid[] | N | `'{}'` | ≤ 20; members with `org.billing:read_usage` | |
| notify_in_app | boolean | N | true | | F25 staff_notification |
| is_muted | boolean | N | false | | |
| last_triggered_usage_period_start | timestamptz | Y | | | Dedup: fires at most once per usage month |
| last_triggered_at | timestamptz | Y | | | |
| cap_active | boolean | N | false | | True while a cap is in force this period |

Indexes: `(organization_id, target_type, meter_key)`.

### 5.20 `dunning_case` (O, prefix `dun`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| organization_id | uuid | N | | FK → organization.id; partial UNIQUE WHERE status = 'open' | |
| subscription_id | uuid | N | | FK → subscription.id | |
| first_failed_invoice_id | uuid | N | | FK → billing_invoice.id | |
| status | enum(open\|resolved\|written_off\|canceled) | N | `open` | | |
| stage | enum(retrying\|grace\|read_only\|suspended\|pending_deletion) | N | `retrying` | | §7.3 |
| schedule | enum(card_standard\|sepa_standard\|invoice_net_terms) | N | | | Selects timeline (§8.9) |
| started_at | timestamptz | N | now() | | Day 0 |
| next_action_at | timestamptz | N | | | Scheduler pointer |
| next_action | enum(retry_payment\|send_reminder\|enter_read_only\|enter_suspended\|schedule_deletion) | N | | | |
| retries_done | smallint | N | 0 | | |
| reminders_sent | jsonb | N | `'[]'` | | `[{template, at}]` |
| is_paused | boolean | N | false | | Platform admin pause (e.g. negotiated) |
| paused_until | timestamptz | Y | | | |
| pause_reason | text | Y | | | |
| requires_manual_review | boolean | N | false | | Enterprise: suspension needs approval |
| resolved_at | timestamptz | Y | | | |
| resolution | enum(paid\|credited\|written_off\|org_deleted) | Y | | | |

### 5.21 `billing_provider_event` (G, no prefix) — **NEW — not in registry**
Inbound provider webhook log for idempotent processing.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| provider | text | N | | | `stripe` |
| provider_event_id | text | N | | UNIQUE (provider, provider_event_id) | |
| type | text | N | | | Normalized type (§9.6) |
| organization_id | uuid | Y | | FK → organization.id | Resolved from customer ref |
| payload | jsonb | N | | | Raw body (no PAN; provider never sends it) |
| signature_valid | boolean | N | | | |
| received_at | timestamptz | N | now() | | |
| processed_at | timestamptz | Y | | | |
| status | enum(pending\|processed\|ignored\|failed) | N | `pending` | | |
| error | text | Y | | | |
| attempts | smallint | N | 0 | | |

Retention 400 days.

### 5.22 ER diagram

```mermaid
erDiagram
    organization ||--|| billing_account : has
    organization ||--o{ subscription : has
    organization ||--o{ entitlement_override : has
    organization ||--o{ usage_event : emits
    organization ||--o{ usage_record : aggregates
    organization ||--o{ usage_alert : configures
    organization ||--o{ dunning_case : has
    billing_account ||--o{ billing_payment_method : stores
    billing_account ||--o{ billing_invoice : billed_to
    billing_account ||--o{ credit_grant : holds
    plan ||--o{ plan_price : priced_as
    plan ||--o{ plan_entitlement : grants
    plan_price ||--o{ plan_price_meter_rate : meters
    usage_meter ||--o{ plan_price_meter_rate : rated_by
    usage_meter ||--o{ usage_record : measures
    subscription }o--|| plan : base_plan
    subscription }o--|| plan_price : price
    subscription ||--o{ subscription_item : contains
    subscription_item }o--o| plan : addon_or_base
    subscription ||--o{ billing_invoice : generates
    billing_invoice ||--o{ billing_invoice_line : contains
    billing_invoice ||--o{ billing_credit_note : credited_by
    billing_invoice_line }o--o| credit_grant : draws_down
    dunning_case }o--|| billing_invoice : first_failed
    dunning_case }o--|| subscription : for
    environment ||--o{ usage_event : source
    environment ||--o{ usage_record : scoped
```

---

## 6. Business rules & invariants

### 6.1 Plan catalog (seed data, v1)

Prices shown in EUR; USD prices are numerically identical (`$`), GBP is out of scope for v1. Annual price = **10 × monthly** (2 months free). All amounts exclude VAT.

#### 6.1.1 Base fees & pricing models

| | **Starter** | **Growth** | **Scale** | **Enterprise** |
|---|---|---|---|---|
| key | `starter` | `growth` | `scale` | `enterprise` |
| tier_rank | 10 | 20 | 30 | 40 |
| Self-serve | ✔ | ✔ | ✔ | ✗ (contact sales) |
| Monthly base | €49 | €299 | €1,199 | contract (from €3,000) |
| Annual base | €490 | €2,990 | €11,990 | contract |
| Pricing models | orders | orders \| gmv | orders \| gmv | contract |
| Trialable | ✗ | ✔ 14 days | ✔ 14 days | POC by sales (override-based) |
| Live payments (`payments.live_mode`) | ✔ | ✔ | ✔ | ✔ |

#### 6.1.2 Metered rates (`plan_price_meter_rate`) per usage month

| Meter | Starter (orders) | Growth (orders) | Growth (gmv) | Scale (orders) | Scale (gmv) |
|---|---|---|---|---|---|
| orders included | 500 | 5,000 | unlimited | 30,000 | unlimited |
| orders overage | €0.25 / order | €0.12 / order | — | €0.06 / order | — |
| gmv included | — | — | €100,000 | — | €750,000 |
| gmv overage | — | — | 0.40 % | — | 0.25 % |
| api_calls included | 1,000,000 | 10,000,000 | max(10 M, 50 × GMV) | 50,000,000 | max(50 M, 50 × GMV) |
| api_calls overage | €5 / 100k | €4 / 100k | €4 / 100k | €3 / 100k | €3 / 100k |
| mcp_calls included | 10,000 | 100,000 | 100,000 | 500,000 | 500,000 |
| mcp_calls overage | €1.00 / 1k | €0.80 / 1k | €0.80 / 1k | €0.50 / 1k | €0.50 / 1k |
| emails included | 0 | 0 | 0 | 0 | 0 |
| emails overage | €0.90 / 1k | €0.70 / 1k | €0.70 / 1k | €0.45 / 1k | €0.45 / 1k |
| sms_segments included | 0 | 0 | 0 | 0 | 0 |
| sms overage | rate card (§6.1.5) | rate card | rate card | rate card | rate card |
| push included | 50,000 | 500,000 | 500,000 | 2,000,000 | 2,000,000 |
| push overage | €0.10 / 1k | €0.08 / 1k | €0.08 / 1k | €0.05 / 1k | €0.05 / 1k |
| storage_gb included | 10 | 100 | 100 | 500 | 500 |
| storage overage | €0.10 / GB-month | €0.08 | €0.08 | €0.06 | €0.06 |

> **Decision 2026-12-03 (managed sending):** no base plan includes any emails or SMS segments, so nobody pays for what they do not use. Sending (email and SMS alike) is done by **delivery-provider extensions**: the merchant's own accounts (SMTP, SES, Postmark, Twilio, Infobip …) or the platform's own **"{Brand} Email Messenger"** and **"{Brand} SMS Messenger"**. These two are ordinary extensions in the same catalog and compete with the other providers on equal terms (F19.7 provider kinds `managed_email`, `managed_sms`). A merchant who installs one pays per email / per segment from the first message, at the rates in the `emails` and `sms_segments` rows of this table (SMS by country, §6.1.5); the per-plan rate differences remain, so higher plans get lower rates. Sends through any other provider are never metered or charged. All prices here are **placeholders** (the email provider is expected to be Resend); platform admins change them in `plan_price_meter_rate` without a release (BR-F03-01). The volume add-on `addon_email_100k` is removed (there are no included emails to extend). **No Free plan** (decided 2026-12-03): the `Free` column in this section, the Free-plan hard caps and the Free inactivity lifecycle are superseded and still to be reworked; see 90 §C13.

Enterprise: every rate is contract-defined (via `plan_price` of model `contract` created per contract + `entitlement_override`).
GMV-model API allowance: `included = max(plan included, api_calls.per_gmv_unit × GMV_of_month_in_billing_currency)`, evaluated at month close (provisional during the month using GMV to date).

#### 6.1.3 Entitlement matrix (`plan_entitlement`)

| Key | Starter | Growth | Scale | Enterprise |
|---|---|---|---|---|
| stores.max | 1 | 3 | 10 | unlimited |
| environments.non_production_per_store.max | 2 | 3 | 5 | 10 |
| staff_seats.max | 5 | 15 | 50 | unlimited |
| custom_roles.enabled / .max | ✗ / 0 | ✔ / 10 | ✔ / 50 | ✔ / unlimited |
| channel_restricted_roles.enabled | ✗ | ✔ | ✔ | ✔ |
| channels.max (per env) | 3 | 10 | 50 | unlimited |
| warehouses.max (per env) | 5 | 20 | 100 | unlimited |
| variants.max (per env) | 10,000 | 100,000 | 1,000,000 | unlimited |
| journeys.active.max (per env) | 3 | 25 | 100 | unlimited |
| segments.max (per env) | 10 | 100 | 500 | unlimited |
| automations.enabled | ✔ | ✔ | ✔ | ✔ |
| sms.enabled | ✔ (pay per segment) | ✔ (pay per segment) | ✔ (pay per segment) | ✔ |
| loyalty.enabled | ✗ | ✔ | ✔ | ✔ |
| webhooks.max (per env) | 20 | 100 | 500 | unlimited |
| apps.max (per env) | 10 | 50 | 200 | unlimited |
| custom_domains.max (per org) | 1 | 5 | 25 | unlimited |
| audit_log.retention_days | 30 | 90 | 365 | 730 (contract up to 2,555) |
| audit_log.export | ✔ | ✔ | ✔ | ✔ |
| audit_log.streaming | ✗ | add-on | ✔ | ✔ |
| backups.retention_days | 7 | 14 | 30 | 90 |
| environments.clone | ✔ | ✔ | ✔ | ✔ |
| environments.config_promotion | ✗ | ✔ | ✔ | ✔ |
| environments.data_residency_choice | ✗ | ✗ | ✔ | ✔ |
| environments.inactivity_suspend_days | NULL | NULL | NULL | NULL |
| security.mfa_enforcement | ✔ | ✔ | ✔ | ✔ |
| security.session_policy | ✔ | ✔ | ✔ | ✔ |
| security.sso | ✗ | add-on | ✔ | ✔ |
| security.scim | ✗ | ✗ | ✔ | ✔ |
| security.ip_allowlist | ✗ | ✗ | ✔ | ✔ |
| support_access.enabled | ✔ | ✔ | ✔ | ✔ |
| payments.live_mode | ✔ | ✔ | ✔ | ✔ |
| api_calls.per_gmv_unit | — | 50 | 50 | contract |
| api_calls.high_tide_months_per_year | 0 | 1 | 2 | contract (default 3) |
| rate_limit.admin_api.rps | 20 | 50 | 200 | contract (default 500) |
| rate_limit.storefront_api.rps | 100 | 400 | 1,500 | contract (default 5,000) |
| rate_limit.burst_multiplier | 3 | 3 | 4 | 4 |
| support.level | email | email | priority | dedicated |
| sla.uptime | none | 99.5 | 99.9 | 99.95 |

Default region for orgs without `environments.data_residency_choice`: the two standard regions (`eu-central`, `us-east`) are selectable by **all** plans; additional regions (e.g. `eu-west`, `ap-southeast`) require the entitlement.

#### 6.1.4 Add-ons (`plan.kind = addon`)

| key | Name | Price / month (annual ×10) | Compatible | Max qty | Entitlement deltas (combine) |
|---|---|---|---|---|---|
| addon_extra_store | Additional store | €99 per store | growth, scale | 20 | stores.max +1 (add) |
| addon_extra_sandbox | Additional non-production environment | €29 | starter, growth, scale | 10 | environments.non_production_per_store.max +1 (add) |
| addon_seat_pack_5 | 5 additional seats | €40 | starter, growth, scale | 20 | staff_seats.max +5 (add) |
| addon_sso | SSO (SAML/OIDC) | €199 | growth | 1 | security.sso = true (or) |
| addon_audit_streaming | Audit log streaming + 365-day retention | €149 | growth | 1 | audit_log.streaming = true (or); audit_log.retention_days = 365 (max) |
| addon_priority_support | Priority support | €249 | starter, growth | 1 | support.level = priority (max) |
| addon_storage_100 | 100 GB storage | €8 | starter, growth, scale | 100 | storage_gb.included +100 (add) |
| addon_loyalty | Loyalty & referrals | €99 | starter | 1 | loyalty.enabled = true (or) |

Enum ordering for `max`: support.level community < email < priority < dedicated; sla.uptime none < 99.5 < 99.9 < 99.95.

Prepaid packs (one-off invoice → `credit_grant.kind = prepaid`, `meter_keys` restricted, expires after 12 months): SMS credit €50/€200/€1,000; MCP credit €100.

#### 6.1.5 SMS rate card
Per-segment price by destination country, stored in `plan_price_meter_rate.tiers` of `sms_segments` as `{ "country_rates": { "PL": "0.045", "DE": "0.085", "US": "0.012", "GB": "0.040", "*": "0.090" } }` (EUR). Included segments are consumed in event order regardless of country.

### 6.2 Rules

**Catalog & entitlements**
- **BR-F03-01** Plans, prices and entitlements are platform-global and managed only by platform admins (`platform_role ∈ {platform_admin}`); changes are audited (F02 audit with `organization_id = NULL`).
- **BR-F03-02** A `plan_price` referenced by any subscription is immutable; edits create a new `price_version`. Existing subscriptions keep their price until a platform-admin **price migration** (notice ≥ 30 days emailed; applied at next renewal).
- **BR-F03-03** Entitlement changes to a plan apply to all subscribers immediately **only when they increase** a limit or enable a feature. Decreases apply to new subscriptions; existing subscribers get an automatic `entitlement_override(source = grandfather)` preserving the old value, until migrated.
- **BR-F03-04** Effective entitlements = plan values ⊕ active add-ons ⊕ active overrides (algorithm §8.1). Resolution is deterministic and cached per org with a version counter bumped on any input change.
- **BR-F03-05** During a trial the effective entitlements are those of `trial_plan_id` (not the paid plan) — except `payments.live_mode`, which is granted only if a payment method is on file.

**Subscription & lifecycle**
- **BR-F03-06** Every organization has exactly one subscription with `status ≠ ended`. Creating an organization creates a `billing_account` (currency from creator's country: US → USD, otherwise EUR; editable until first finalized invoice) and a **14-day trial subscription** (`status = trialing`, `plan_id` = the plan chosen at sign-up, Starter by default; no payment method required). There is no Free plan (90 §C13).
- **BR-F03-07** Billing anchor = time of first paid subscription start (UTC). Monthly periods use the same day-of-month; for anchors on the 29th–31st, months without that day use their last day. Annual periods = 12 months from anchor. Usage months always follow the monthly anchor.
- **BR-F03-08** Upgrades (higher `tier_rank`, adding add-ons, increasing add-on quantity, month→year) take effect **immediately** with proration (§8.4). Downgrades (lower tier, removing/reducing add-ons, year→month, orders↔gmv model switch) are **scheduled for period end** by default; immediate downgrade is allowed only month→month and issues a proration credit (`credit_grant.kind = proration`), never a cash refund.
- **BR-F03-09** A downgrade (scheduled or immediate) is rejected with `DOWNGRADE_BLOCKED` if validation (§8.5) finds hard-limit violations at request time. A scheduled downgrade is re-validated at execution; if violations appeared meanwhile, the change is **postponed one period**, the owner is emailed, and `subscription.updated` is emitted with `scheduled_change.blocked_reason`.
- **BR-F03-10** Pricing-model switch (orders ↔ gmv) is allowed at most once per 3 usage months and only at a usage-month boundary.
- **BR-F03-11** A paid plan requires: `billing_account.legal_name`, `address` (street, city, postal code, country) and a default payment method in status `active`/`expiring` (or `collection_method = send_invoice`). Missing ⇒ `PAYMENT_METHOD_REQUIRED` / `REQUIRED` field errors.
- **BR-F03-12** Initial payment for an upgrade must succeed (or require customer action, e.g. 3-D Secure) before entitlements change. Status `incomplete` lasts ≤ 23 h; then the change is abandoned and the previous plan remains.
- **BR-F03-13** Cancellation (`subscription.cancel`) sets `cancel_at_period_end = true`. At period end the subscription becomes `expired` (BR-F03-24; data is not deleted). Final usage invoice is generated at that boundary. Deleting the organization is a separate F02 operation (which cancels immediately, see BR-F03-44).
- **BR-F03-14** Reactivation before period end clears `cancel_at_period_end`. After expiry, "reactivating" means choosing a plan with a payment method (BR-F03-24).
- **BR-F03-15** Annual subscriptions: base fee invoiced in advance yearly; usage overage invoiced **monthly in arrears** on separate `subscription_cycle` invoices.
- **BR-F03-16** Renewal reminders: annual plans 30 and 7 days before renewal; contract plans 90/60/30 days before `contract_ends_on`.

**Trials**
- **BR-F03-20** One trial per organization (`billing_account.trial_used_at`) and per payment-method fingerprint / owner `user_account` across orgs within 12 months (anti-abuse). Violations ⇒ `INVALID` with `details.reason = trial_already_used`.
- **BR-F03-21** Trials require no payment method. Reminder emails at T−7, T−3, T−1 days. At `trial_end`: if a default payment method exists and the owner opted in ("continue on Growth after trial", default ON when card present), the subscription converts to the trial plan (invoice immediately); otherwise it reverts to the pre-trial plan; a new organization's first trial has none, so the subscription becomes `expired` (BR-F03-24).
- **BR-F03-22** Reverting from a trial applies downgrade validation. Violations do **not** delete data: the org gets `organization.set_status(read_only, reason = plan_limits_exceeded)` until resolved (see Open question OQ-F03-01 — new `status_reason` value requested from F02). Resolution (upgrade or removing excess resources) restores `active` within 1 minute.
- **BR-F03-23** Trial usage within the trial plan's included quantities is free; overage during a trial is **not billed** but is capped by **trial hard caps** (platform-settings defaults: 100 test orders per month, 5,000 managed emails, 0 managed SMS segments without a payment method, 10,000 MCP calls).
- **BR-F03-24** **Expiry** (no Free plan): when a trial ends without conversion, or a cancellation takes effect at period end, the subscription becomes `expired` and F03 requests `organization.set_status(read_only, reason = no_active_plan)`. Reads, exports and invoice download keep working; `checkout.create`, new orders, publishing and all message sends are blocked; existing orders and in-flight checkouts follow the never-blocked list (BR-F03-63). Billing contacts get reminder emails at expiry + 1, + 7 and + 21 days. Choosing a plan with a payment method restores `active` within 1 minute. After the retention period (platform setting `billing.expired_retention_days`, default 30) F03 requests F02 organization deletion (F02 grace applies).

**Billing account, tax & payment methods**
- **BR-F03-30** `billing_account.currency` is immutable after the first finalized invoice (`has_finalized_invoice`). Changing currency afterwards requires platform support (closing the account's subscription and recreating).
- **BR-F03-31** VAT ID handling: on save, normalize (uppercase, strip spaces/dots/dashes), check country prefix = address country (Greece `EL`), check per-country regex, then call VIES asynchronously (timeout 10 s). Status `valid` stores consultation ref + registered name. VIES unavailable ⇒ `unavailable`, retried every 6 h for 72 h, then daily. All `valid` VAT IDs are re-validated monthly before invoice finalization; transition to `invalid` emails billing contacts.
- **BR-F03-32** Tax treatment per invoice (platform seller is an EU-established entity configured in platform settings, `seller_country`):

| Buyer | Condition | Treatment | Rate |
|---|---|---|---|
| EU, country = seller_country | any | standard | domestic VAT rate (e.g. 23 % PL) |
| EU, other member state | vat_id_status = valid | reverse_charge | 0 %, note "Reverse charge — Art. 196 Directive 2006/112/EC" |
| EU, other member state | no valid VAT ID | standard | buyer country VAT (OSS) |
| Non-EU | platform registered for tax in buyer country/state (e.g. GB, NO, CH, AU, US states per nexus) | standard | rate from tax provider |
| Non-EU | otherwise | outside_scope | 0 % |
| Any | tax_treatment = exempt | exempt | 0 %, `tax_exemption_note` printed |

Tax is computed by the adapter's `calculate_tax` when available (e.g. Stripe Tax), else by the built-in EU table above.
- **BR-F03-33** Treatment is decided at finalization from the **current** billing account; it is snapshotted in `buyer_snapshot`. A later VAT ID validation does not change finalized invoices (merchant may ask for credit note + re-issue via support).
- **BR-F03-34** Payment methods: max 5 non-detached per account. The default method cannot be removed while a paid subscription exists unless another active method is set default in the same operation. SEPA requires mandate acceptance text shown in UI; SEPA available only for EUR accounts with SEPA-zone IBAN. Bank transfer is available only with `collection_method = send_invoice` (contract).
- **BR-F03-35** Cards expiring within 30 days move to `expiring`; emails at 30 and 7 days. Expired default card with no alternative ⇒ next charge fails ⇒ dunning.

**Invoicing**
- **BR-F03-40** Invoice numbers are assigned at finalization from a gapless per-seller-entity yearly sequence (`INV-2027-000001`); credit notes use a separate sequence (`CN-2027-000001`). Drafts have no number. Voided invoices keep their number.
- **BR-F03-41** Finalized invoices are immutable; corrections are made only by credit note (§8.8) or void (only if `amount_paid = 0`).
- **BR-F03-42** Invoices with `total_amount = 0` are finalized and marked `paid` immediately (not emailed except the cycle summary, if any lines exist).
- **BR-F03-43** Amounts below the provider minimum charge (€0.50 / $0.50) are not charged; they are carried to the next invoice as `adjustment` line ("carried balance") unless it is a `final` invoice, in which case they are written off.
- **BR-F03-44** Organization deletion (F02 `organization.deletion_scheduled`) immediately: cancels the subscription (`status = canceled`), generates a `final` invoice for unbilled usage and charges it. No refunds of prepaid base fees, except as goodwill by platform admin. Unpaid final invoices go to dunning with `schedule = card_standard` but org deletion proceeds per F02 timeline; case resolution `org_deleted`.
- **BR-F03-45** Invoice PDFs and data are retained 10 years after issue (tax law), even after organization deletion (buyer data kept in snapshots; org row tombstoned by F02).

**Credits**
- **BR-F03-46** Credits are applied **pre-tax** at invoice finalization in order: (1) grants restricted to specific meters (`meter_keys ≠ {}`) on matching lines, (2) earliest `expires_at` first (NULL last), (3) lower `priority`, (4) older `created_at`. Credits never make a line negative; unused remainder stays on the grant.
- **BR-F03-47** Credit grants are in the billing account currency. Expired or voided grants are never applied. Remaining credit on org deletion is forfeited (unless prepaid, in which case platform admin may refund).

**Dunning & status**
- **BR-F03-50** Only F03 dunning, trial-revert/limit logic and platform admins call `organization.set_status` for billing reasons (`billing_past_due`, `billing_unpaid`, `trial_expired`, `plan_limits_exceeded`). F03 must never lift a status that was set for a non-billing reason (`abuse`, `platform`, `owner_request`).
- **BR-F03-51** Full payment of all open invoices of an org in dunning resolves the case and restores `organization.status = active` within 5 minutes of the provider success webhook (target < 60 s). If the org was `pending_deletion` for billing reasons, payment before final deletion restores it.
- **BR-F03-52** Enterprise (`collection_method = send_invoice`) dunning never auto-suspends: entering `suspended` requires a platform admin approval when `requires_manual_review = true` (default for contracts).

**Quota enforcement**
- **BR-F03-60** Count limits (`*.max`) are **hard**: creating/publishing/inviting beyond the limit fails with `PLAN_LIMIT_EXCEEDED`. Existing resources beyond a limit (after downgrade/override expiry) remain usable but no new ones can be created; F02 shows them as "over limit".
- **BR-F03-61** Metered entitlements on paid plans are **soft**: exceeding included quantity produces warnings and overage charges; nothing is blocked (except merchant-configured spend caps, BR-F03-64).
- **BR-F03-62** Trial hard caps (`overage_mode = hard_cap`) block **new** activity of that meter once reached for the usage month (table §8.3), never in-flight work: an order is never refused at checkout completion; the cap is checked at `checkout.create` (F15) only.
- **BR-F03-63** **Never-blocked actions** (no quota, plan-limit, read_only or spend-cap check may reject them; only `suspended` org status and abuse protection may): checkout completion & payment processing including PSP webhooks; order confirmation, fulfillment, cancellation, refunds, returns; inventory deduction; transactional customer messages (order confirmation, shipping, password reset, receipts); outbound webhook delivery; GDPR export/erasure; data export; reading data; deleting resources; member removal/suspension; billing operations; SSO/SCIM deprovisioning.
- **BR-F03-64** Spend caps (`usage_alert.action = cap`) apply only to: marketing emails, marketing SMS, push notifications sent by journeys/broadcasts (F19) and MCP calls (F04). When a cap is active, those operations fail with `SPEND_CAP_REACHED` (new domain code) until the next usage month or until the cap is raised. Transactional messages are never capped.
- **BR-F03-65** Rate limits are enforced by F04 with `RATE_LIMITED` (HTTP 429 + `Retry-After`), not `PLAN_LIMIT_EXCEEDED`. Checkout completion and payment endpoints use a reserved priority lane exempt from plan rate limits (only abuse limits: 10× plan rps).
- **BR-F03-66** Warnings: system `usage_alert`s exist for every metered meter at 80 % and 100 % of included quantity and for every count limit at 80 % and 100 %. Each fires at most once per usage month (meters) or per crossing (count limits; re-arms when usage drops below 75 %).
- **BR-F03-67** Non-production environments: usage × `non_production_factor` counts toward billing **and** quotas. Orders/GMV/API in non-production are free (factor 0) but non-production API traffic is limited to the plan's rps ÷ 2.
- **BR-F03-68** High Tide: Growth/Scale/Enterprise may declare one future or current usage month as High Tide (within `api_calls.high_tide_months_per_year` in a rolling 12 months). During it, `api_calls` included ×3, rate limits ×3, no API overage up to 3× included; beyond 3× normal overage applies. Declaration must be made ≥ 24 h before the month starts, or during the month if declared before 80 % of included API calls is consumed.

**Inactivity lifecycle (optional; no plan sets it by default)**
- **BR-F03-70** For orgs whose effective `environments.inactivity_suspend_days` is not NULL: an environment with no Admin API/dashboard/MCP activity and no orders for N days (N set by plan or override) is warned (email to owners) at N−7 days, then F03 calls F02 `environment.set_status(suspended, reason = inactivity)` at N days. A suspended inactive environment is resumable by any member with `org.environments:write` with one click (≤ 5 min). After a further 60 days suspended, F03 requests F02 environment deletion (F02 7-day grace applies). Orgs with no logged-in member for 180 days get the same warnings and the org is scheduled for deletion (F02) after 30 more days.

---

## 7. State machines

### 7.1 Subscription

```mermaid
stateDiagram-v2
    [*] --> trialing : org created (14-day trial, no payment method)
    active --> trialing : subscription.start_trial
    trialing --> active : trial_end & convert (payment ok) / revert to previous plan
    trialing --> expired : trial_end, no conversion, no previous plan
    active --> expired : cancel_at_period_end reached
    expired --> active : plan chosen & payment ok
    expired --> canceled : retention elapsed / org deletion
    trialing --> incomplete : trial_end & convert & payment requires action
    active --> incomplete : upgrade requires payment action (SCA)
    incomplete --> active : payment confirmed / abandoned after 23 h (previous plan kept)
    active --> past_due : invoice payment failed
    past_due --> active : all open invoices paid
    past_due --> unpaid : dunning reaches stage suspended (day 30)
    unpaid --> active : all open invoices paid
    active --> canceled : organization deletion scheduled (immediate cancel)
    past_due --> canceled : organization deletion scheduled
    unpaid --> canceled : dunning deletion / org deletion
    canceled --> ended : final invoice settled or written off
    ended --> [*]
```

Notes:
- `cancel_at_period_end` is a flag, not a state: at period end the subscription becomes `expired` (BR-F03-24); it is not replaced by another plan.
- Plan changes never create a new subscription row; they end old `subscription_item`s and create new ones. `ended` is reached only when the organization is deleted.

| From | To | Trigger | Guards | Side effects |
|---|---|---|---|---|
| active | trialing | `subscription.start_trial` | BR-F03-20; current plan rank < trial plan rank | `trial_*` set, entitlements bumped, `subscription.updated` |
| trialing | active | scheduler at `trial_end` | — | convert or revert; `subscription.trial_ended` |
| trialing / active | expired | `trial_end` without conversion and no previous plan; or period end with `cancel_at_period_end` | — | `organization.set_status(read_only, no_active_plan)`, reminders (BR-F03-24) |
| expired | active | plan chosen and payment ok | BR-F03-11 | `organization.set_status(active)` |
| active | past_due | invoice `payment_failed` (charge_automatically) / invoice overdue (send_invoice) | — | open `dunning_case` |
| past_due/unpaid | active | invoice paid & no other open overdue invoice | — | resolve case, `organization.set_status(active)` if status_reason is billing |
| past_due | unpaid | dunning stage `suspended` | — | — |
| * | canceled | `organization.deletion_scheduled` consumer | — | final invoice |
| canceled | ended | final invoice `paid`/`void`/`uncollectible` | — | — |

### 7.2 Billing invoice

```mermaid
stateDiagram-v2
    [*] --> draft : generated (cycle / change / one-off)
    draft --> draft : recomputed (late usage before finalize_after)
    draft --> open : finalize (number assigned, tax computed, PDF rendered)
    draft --> [*] : deleted (draft discarded, e.g. abandoned upgrade)
    open --> paid : payment succeeded / total 0 / fully credited
    open --> void : void (amount_paid = 0)
    open --> uncollectible : written off (dunning end or admin)
    uncollectible --> paid : late payment received
    uncollectible --> void : admin void
    paid --> paid : credit note issued (refund / account credit)
```

### 7.3 Dunning case

```mermaid
stateDiagram-v2
    [*] --> retrying : payment failed (day 0)
    retrying --> grace : retries exhausted (day 7)
    grace --> read_only : day 14 → organization.set_status(read_only, billing_past_due)
    read_only --> suspended : day 30 → set_status(suspended, billing_unpaid)
    suspended --> pending_deletion : day 60 → F02 schedule deletion (reason billing_unpaid)
    retrying --> resolved : paid
    grace --> resolved : paid
    read_only --> resolved : paid → set_status(active)
    suspended --> resolved : paid → set_status(active)
    pending_deletion --> resolved : paid before deletion → F02 cancel deletion, set_status(active)
    pending_deletion --> written_off : org deleted (invoices uncollectible)
    resolved --> [*]
    written_off --> [*]
```

`is_paused` freezes `next_action_at` (time stops; stages are not advanced; retries continue only if `paused_retry = true` in pause input).

### 7.4 Billing payment method

```mermaid
stateDiagram-v2
    [*] --> pending_verification : setup session created / SEPA mandate pending / 3DS
    pending_verification --> active : provider confirms
    pending_verification --> detached : setup failed / abandoned 24 h
    active --> expiring : card exp within 30 days
    expiring --> active : provider card updater refreshed expiry
    expiring --> expired : end of exp month
    active --> failed : hard decline (lost/stolen/closed account, SEPA mandate revoked)
    expiring --> failed : hard decline
    failed --> active : provider reports update / successful retry
    active --> detached : payment_method.remove
    expiring --> detached : remove
    expired --> detached : remove / auto after 90 days
    failed --> detached : remove
    detached --> [*]
```

---

## 8. Algorithms & computations

### 8.1 Effective entitlement resolution

```pseudo
function resolve_entitlements(org_id, at = now()):
    cached = cache.get("ent:" + org_id)
    if cached and cached.version == org_billing_version(org_id): return cached.values

    sub   = subscription where organization_id = org_id and status != 'ended'
    base_plan = (sub.status == 'trialing') ? sub.trial_plan_id : sub.plan_id
    values = {}
    for e in plan_entitlement where plan_id = base_plan:
        values[e.key] = value_of(e)                       // set

    for item in subscription_item where subscription_id = sub.id and kind = 'addon' and ends_at is null:
        for e in plan_entitlement where plan_id = item.plan_id:
            cur = values.get(e.key, default_for(e.key))
            switch e.combine:
              'add': values[e.key] = is_unlimited(cur) ? cur : cur + e.int_value * item.quantity
              'or' : values[e.key] = cur or e.bool_value
              'max': values[e.key] = enum_max(e.key, cur, e.enum_value)
              'set': values[e.key] = value_of(e)

    overrides = entitlement_override where organization_id = org_id
                and revoked_at is null and starts_at <= at and (expires_at is null or expires_at > at)
                order by mode desc /* replace first, then add */, created_at
    for o in overrides:
        values[o.key] = (o.mode == 'replace') ? value_of(o) : add(values[o.key], value_of(o))

    if sub.status == 'trialing' and no_active_payment_method(org_id):
        values['payments.live_mode'] = false               // BR-F03-05
    if high_tide_active(sub, at):
        values['api_calls.monthly.included']  *= 3
        values['rate_limit.admin_api.rps']    *= 3
        values['rate_limit.storefront_api.rps'] *= 3

    cache.set("ent:" + org_id, {version, values}, ttl = 5 min)
    return values
```
`org_billing_version` increments on: subscription/item change, override create/revoke/expiry (scheduler bumps at `starts_at`/`expires_at`), trial start/end, High Tide month start/end, plan entitlement edits (bumps all subscribers of that plan). F04 gateway receives an `entitlements.changed` internal notification to refresh rate limiters within 60 s.

### 8.2 Count-limit check (`entitlements.check`)

Each consuming module registers a **counter provider** for its keys (e.g. F02: `stores.max` → count of non-deleted `store` rows in org; F05: `channels.max` → count of `channel` rows in environment).

```pseudo
function entitlements_check(org_id, key, requested_delta = 1, scope = {environment_id?, store_id?}):
    ent = resolve_entitlements(org_id)
    meta = KEY_REGISTRY[key]
    if meta.type == 'bool':
        return ent[key] ? OK : error(FEATURE_NOT_IN_PLAN, {entitlement_key: key, plan_key: current_plan_key(org_id)})
    limit = ent[key]
    if limit is UNLIMITED: return OK
    current = counter_provider(key).count(org_id, scope)     // executed inside caller's transaction
    if current + requested_delta > limit:
        return error(PLAN_LIMIT_EXCEEDED, {
            entitlement_key: key, limit, current, requested: requested_delta,
            plan_key: current_plan_key(org_id),
            upgrade_plan_key: smallest_public_plan_with(key, current + requested_delta)  // null if none (contact sales)
        })
    return OK
```

Concurrency: the caller takes a transaction-scoped advisory lock on `hash(org_id, key, scope)` before calling `check` and inserting, so two concurrent creates cannot both pass at `limit − 1`. Bulk operations pass `requested_delta = n` (all-or-nothing for synchronous bulk ≤ 100; F23 jobs check per batch and fail remaining items with `PLAN_LIMIT_EXCEEDED`).

Seat counting (`staff_seats.max`): `count(organization_member where status = 'active') + count(invitation where status = 'pending' and expires_at > now())`. Platform support impersonation sessions never count.

### 8.3 Metered quota & hard-cap check

```pseudo
function metered_check(org_id, meter_key, quantity, context):
    // Called only at the gate points listed below; never at never-blocked actions (BR-F03-63)
    sub  = active_subscription(org_id)
    rate = metered_item(sub, meter_key).rate_snapshot
    used = usage_month_billable_total(org_id, meter_key)       // from usage_record + pending counter cache
    if rate.overage_mode == 'hard_cap' and used + quantity > rate.included_quantity:
        return error(PLAN_LIMIT_EXCEEDED, {entitlement_key: rate_entitlement_key(meter_key),
                                          limit: rate.included_quantity, current: used, requested: quantity, ...})
    cap = active_spend_cap(org_id, meter_key, context.environment_id)
    if cap and context.message_category != 'transactional' and used + quantity > cap.threshold_quantity:
        return error(SPEND_CAP_REACHED, {meter_key, cap_threshold: cap.threshold_quantity, current: used})
    return OK
```

Gate points (who calls `metered_check`):

| Meter | Gate (blocked when cap/hard cap reached) | Never gated |
|---|---|---|
| orders (trial hard cap) | F15 `checkout.create` (Storefront & Admin) | `checkout.complete`, draft order completion of existing drafts, order edits |
| mcp_calls (trial hard cap; spend cap) | F04 MCP server before tool execution | — |
| emails (trial hard cap; spend cap marketing) | F19 broadcast send, journey email step (marketing category) | transactional notifications, staff notifications, auth emails |
| sms_segments | F19 marketing SMS sends | transactional SMS (OTP, shipping) |
| push_notifications | F19 marketing push | transactional push |
| storage_gb (trial) | F09 `upload_session.create` when gauge ≥ included | reads, deletes, renditions of existing assets |
| api_calls (trial) | not hard-capped; throttled to 50 % rps after 100 % of included until month end | — |

`usage_month_billable_total` uses a fast counter (in-memory/Redis per org×meter×month, incremented synchronously by `usage.record`, reconciled hourly from `usage_record`); tolerance: may overshoot a hard cap by at most the in-flight requests (< 1 %).

### 8.4 Proration (upgrade / immediate change)

```pseudo
function preview_change(sub, target): // target = {plan_price, addons[], interval}
    now = current_time()
    if is_downgrade(sub, target) and not target.immediate:
        return {effective_at: sub.current_period_end, amount_due_now: 0, scheduled: true,
                violations: validate_downgrade(sub.organization_id, target)}

    period_secs   = sub.current_period_end - sub.current_period_start
    remaining     = sub.current_period_end - now
    f             = remaining / period_secs                               // 0..1, 6 decimal places

    lines = []
    for item in current_billable_items(sub):           // base + addons (not metered)
        credit = round_minor(item.unit_amount * item.quantity * f, currency)
        lines += {kind: 'proration', description: "Unused time on " + item.name, amount: -credit}

    if target.interval != sub.interval:                 // month→year: new period starts now
        new_period = (now, add_interval(now, target.interval))
        for t in target_items(target):
            lines += {kind: t.kind, amount: t.unit_amount * t.quantity, period: new_period}
        anchor_changes_to = now
    else:
        for t in target_items(target):
            charge = round_minor(t.unit_amount * t.quantity * f, currency)
            lines += {kind: 'proration', description: "Remaining time on " + t.name, amount: charge}

    net = Σ lines.amount
    if net < 0:     // immediate downgrade (month→month only)
        return {amount_due_now: 0, credit_grant: {kind: 'proration', amount: -net}, lines}
    credits = simulate_credit_drawdown(sub.organization_id, lines)        // §8.11
    tax     = compute_tax(billing_account, net - credits)
    return {amount_due_now: net - credits + tax, lines, tax, effective_at: now, violations: []}
```

Metered items: an upgrade switches metered rates **for the whole current usage month** (new included quantities and overage rates apply from the month start — customer-favourable, simple). A downgrade to fewer included units only happens at period end, so no mid-month metered proration is needed.
Rounding: per line to currency minor unit, ROUND_HALF_UP (01 §6.1).

Example: Starter monthly (€49) → Growth monthly (€299) on day 10 of a 31-day period (f = 21/31 = 0.677419):
`−49 × 0.677419 = −33.19`, `+299 × 0.677419 = +202.55` ⇒ net €169.36 + VAT.

### 8.5 Downgrade validation

```pseudo
function validate_downgrade(org_id, target):
    target_ent = resolve_entitlements_for(target, overrides_of(org_id))
    violations = []
    for key in KEY_REGISTRY where type == 'int' and enforcement == 'hard':
        for scope in scopes_of(key, org_id):        // org, each store, each environment
            current = counter_provider(key).count(org_id, scope)
            if target_ent[key] is not UNLIMITED and current > target_ent[key]:
                violations += {entitlement_key: key, scope, current, limit: target_ent[key],
                               remediation: REMEDIATION[key]}
    for key in KEY_REGISTRY where type == 'bool':
        if current_ent[key] and not target_ent[key] and feature_in_use(key, org_id):
            violations += {entitlement_key: key, in_use: describe_usage(key), remediation: REMEDIATION[key]}
    return violations
```

`feature_in_use` checks: `security.sso` → any active `sso_connection`; `security.scim` → active SCIM token; `security.ip_allowlist` → non-empty `organization.ip_allowlist`; `custom_roles.enabled` → any role assignment to a custom role; `loyalty.enabled` → active `loyalty_program`; `audit_log.streaming` → active stream; `payments.live_mode` → any live `payment_gateway_config`; `environments.config_promotion` → never blocks (feature just disappears); `channel_restricted_roles.enabled` → any assignment with `channel_ids`.

Example `DOWNGRADE_BLOCKED` error:
```json
{
  "code": "DOWNGRADE_BLOCKED",
  "message": "Your organization uses more than the Starter plan allows.",
  "details": {
    "target_plan_key": "starter",
    "violations": [
      { "entitlement_key": "stores.max", "scope": {"type": "organization"}, "current": 3, "limit": 1,
        "remediation": "Delete 2 stores or keep Growth." },
      { "entitlement_key": "staff_seats.max", "scope": {"type": "organization"}, "current": 9, "limit": 5,
        "remediation": "Remove 4 members or revoke pending invitations." },
      { "entitlement_key": "security.sso", "in_use": "1 active SSO connection (Okta)",
        "remediation": "Deactivate SSO connection before downgrading." }
    ]
  }
}
```

### 8.6 Usage ingestion & aggregation

**Producer contract** (`usage.record`, internal, async, fire-and-forget):
```json
{
  "meter_key": "orders",
  "organization_id": "org_…", "store_id": "str_…", "environment_id": "env_…",
  "quantity": "1",
  "occurred_at": "2026-12-02T10:15:00Z",
  "idempotency_key": "order.created:ord_7Hk…",
  "source": "f18.order",
  "dimensions": { "channel_id": "chn_…", "origin": "checkout" }
}
```
- Producers write the record into their **regional outbox** within the business transaction (or, for the gateway, batch every 10 s with per-request keys collapsed into a counted batch: `idempotency_key = "gw:" + node_id + ":" + window_start`, `quantity = n`).
- A regional shipper forwards batches to the control-plane ingestion endpoint (mTLS, at-least-once). Ingestion inserts into `usage_event` with `ON CONFLICT (organization_id, meter_key, idempotency_key) DO NOTHING`.
- Validation: unknown meter ⇒ dead-letter; negative quantity without `allows_negative`/`is_correction` ⇒ dead-letter; `occurred_at` > received + 5 min ⇒ clamp to received_at and flag.

**GMV conversion**: `quantity_billing_currency = quantity × fx(currency → billing_currency, date(occurred_at))` using the platform's daily reference rates (ECB), rounded to 4 decimals; missing rate ⇒ previous business day.

**Aggregator** (every 5 min):
```pseudo
for batch in usage_event where aggregated_at is null order by received_at limit 10000:
    for ev in batch:
        sub = subscription_at(ev.organization_id, ev.occurred_at)
        month = usage_month_containing(sub, ev.occurred_at)
        if month.is_final:                                // invoice already finalized
            month = current_usage_month(sub)                // late event → current month
            ev.dimensions.late_from_period = original_month.start
        factor = (ev.environment_type == 'production' or ev.environment_id is null) ? 1
                 : coalesce(rate.non_production_factor, meter.non_production_factor)
        qty = (meter.key == 'gmv') ? ev.quantity_billing_currency : ev.quantity
        for kind in ['hour','day','usage_month']:
            upsert usage_record(org, meter, env, kind, period_start_for(kind, ev, month))
               set quantity += qty, billable_quantity += qty * factor,
                   event_count += 1, last_event_at = max(...), updated_at = now()
        ev.attributed_usage_period_start = month.start; ev.aggregated_at = now()
```
Gauges: producers send a sample every hour (`quantity` = absolute value, `idempotency_key = meter:env:hour`). Aggregation for gauges: hour row = last sample; day row `peak_quantity` = max of hours; usage_month `quantity` = per meter aggregation (`avg_of_daily_max` for storage: Σ daily peaks / days in month; `max` for seats/environments/journeys).

**Corrections**: producers send `is_correction = true`, negative quantity, `corrects_idempotency_key`. Example: order cancelled within 1 h, never paid, payment failure ⇒ `orders` correction −1. GMV refunds ⇒ `gmv` −amount (no `is_correction` needed since `allows_negative`). Month totals for `gmv` are floored at 0 when billing.

### 8.7 Invoice generation (cycle)

```pseudo
// Runs every 10 min; picks subscriptions whose usage_period_end <= now or current_period_end <= now
function close_cycle(sub):
    tx:
      inv = new billing_invoice(kind='subscription_cycle', status='draft', currency=sub.currency,
                                collection_method=sub.collection_method,
                                finalize_after = now + USAGE_GRACE (24 h))
      // 1. Base fees in advance for the new period (if base period rolled)
      if sub.current_period_end <= now:
          apply_scheduled_change_if_any(sub)            // re-validates (BR-F03-09); may set `expired` on cancel
          advance_base_period(sub)
          for item in billable_items(sub): inv.lines += base/addon line for new period
      // 2. Usage in arrears for the closed usage month
      closed = sub.usage_period (start,end); advance_usage_period(sub)
      for item in metered_items(sub):
          inv.lines += overage_lines(sub, item, closed)    // §8.10
      // 3. Prior-period late usage
      inv.lines += late_usage_lines(sub, closed)
      if inv.lines.empty: discard; return
      save inv (draft)

function finalize(inv):                                  // at finalize_after (or immediately for change/one_off)
    recompute usage lines (late events up to now are included)
    mark usage_record(usage_month = closed).is_final = true
    apply_credits(inv)                                   // §8.11
    compute_tax(inv)                                     // BR-F03-32
    inv.number = next_gapless_number('INV', year(now))
    inv.buyer_snapshot = snapshot(billing_account); inv.seller_snapshot = snapshot(platform_entity)
    inv.status = 'open'; inv.issued_at = now; inv.due_at = now + net_terms_days
    render_pdf(inv); emit billing.invoice.finalized
    if inv.total_amount == 0: mark_paid(inv)
    elif inv.collection_method == 'charge_automatically': enqueue collect(inv)
    else: email invoice with bank details
```

Subscription-change invoices (`kind = subscription_change`) are finalized immediately (no usage grace) and charged synchronously as part of `subscription.change`.

### 8.8 Credit note

```pseudo
function create_credit_note(invoice, lines[{invoice_line_id, amount}], reason, settlement):
    assert invoice.status in ('open','paid')
    assert Σ amounts <= invoice.total_amount - Σ existing credit notes(invoice)
    tax = Σ round_minor(line.amount * line.tax_ratio)   // proportional to original line tax
    cn = billing_credit_note(number = next_gapless_number('CN', year), ...)
    switch settlement:
      'reduce_amount_due': require invoice.status == 'open'; invoice.amount_remaining -= cn.total; if 0 ⇒ paid
      'refund': require invoice.amount_paid >= cn.total; adapter.refund(invoice.provider_payment_ref, cn.total, key=cn.id)
      'account_credit': credit_grant(kind='goodwill', amount=cn.total, source_credit_note_id=cn.id)
    emit billing.credit_note.created
```

### 8.9 Dunning scheduler

Timelines (day offsets from `dunning_case.started_at`; times run at 10:00 UTC except immediate actions):

| Day | card_standard | sepa_standard | invoice_net_terms (day 0 = due date) |
|---|---|---|---|
| 0 | Charge failed → `retrying`; email **payment_failed** (with "Update payment method" link); banner "Payment failed"; subscription `past_due` | Debit returned (may arrive D+2..D+5 after charge) → same | Invoice overdue → email **invoice_overdue** |
| 1 | Retry #1 | — | — |
| 3 | Retry #2; email **payment_failed_reminder** | — | — |
| 5 | Retry #3 | Retry once (re-debit) | — |
| 7 | Retry #4 (last automatic); stage `grace`; email **access_restriction_warning** ("read-only on day 14") | stage `grace`; email asks for card | Reminder #2 |
| 12 | Email **read_only_tomorrow** (2 days notice) | same | — |
| 14 | stage `read_only` → `organization.set_status(read_only, billing_past_due)`; email **account_read_only** | same | Reminder #3 |
| 21 | Retry #5 (if method changed since last attempt, no wait); email reminder | same | — |
| 30 | stage `suspended` → `set_status(suspended, billing_unpaid)`; subscription `unpaid`; email **account_suspended** | same | stage `read_only` (requires_manual_review ⇒ task to finance) |
| 45 | Email **deletion_warning** ("data deleted on day 90") | same | stage `suspended` (manual review) |
| 60 | stage `pending_deletion` → F02 `organization.schedule_deletion(reason=billing_unpaid, grace_days=30)`; email **deletion_scheduled** | same | manual only |
| 90 | F02 deletes org; invoices → `uncollectible`; case `written_off` | same | manual only |

Rules:
- Adding/updating a payment method or clicking "Pay now" triggers an immediate collection attempt of **all open invoices** oldest first (`invoice.pay`).
- Retry uses the default method; if it is `failed`/`expired`, retries skip the charge (no point) but keep emails/stages.
- Hard declines (`stolen_card`, `lost_card`, `pickup_card`, `account_closed`, `mandate_revoked`) mark the method `failed` and skip remaining automatic retries.
- Emails go to billing_email + cc + all org Owners; in-app notification to members with `org.billing:read`.

```pseudo
every 5 min:
  for case in dunning_case where status='open' and not is_paused and next_action_at <= now:
      timeline = TIMELINES[case.schedule]
      step = timeline.step_at(day_offset(case.started_at, now))
      switch case.next_action:
        retry_payment: for inv in open_invoices(case.org): collect(inv, reason='dunning_retry')
        send_reminder: send_email(step.template, case); case.reminders_sent += {...}
        enter_read_only: if org.status == 'active': set_status(read_only, 'billing_past_due'); case.stage='read_only'
        enter_suspended: if case.requires_manual_review: create_admin_task(); else set_status(suspended,'billing_unpaid'); sub.status='unpaid'
        schedule_deletion: F02.organization.schedule_deletion(org, reason='billing_unpaid', grace_days=30); case.stage='pending_deletion'
      case.next_action, case.next_action_at = timeline.next_after(now)
      emit billing.dunning.stage_changed if stage changed

on invoice paid:
  if no open overdue invoices for org and open case exists:
      case.status='resolved'; case.resolution='paid'; sub.status='active'
      if org.status_reason in ('billing_past_due','billing_unpaid'):
          if org.status == 'pending_deletion': F02.organization.cancel_deletion(org)
          set_status(active, 'none')
```

### 8.10 Overage computation (per metered item, per closed usage month)

```pseudo
function overage_lines(sub, item, month):
    r = item.rate_snapshot
    billable = Σ usage_record.billable_quantity where period_kind='usage_month' and period_start=month.start
               and meter_key = item.meter_key                     // all environments
    if item.meter_key == 'gmv': billable = max(0, billable)
    included = r.included_quantity + addon_included(sub, item.meter_key)      // e.g. addon_email_100k
    if item.meter_key == 'api_calls':
        if sub.pricing_model == 'gmv': included = max(included, ent['api_calls.per_gmv_unit'] * gmv_of(month))
        if high_tide(sub, month): 
            included = included * 3
    over = max(0, billable - included)
    if over == 0 or r.overage_mode in ('none','hard_cap'): return []
    switch r.overage_mode:
      'per_unit':  amount = over * r.unit_amount
      'per_block': blocks = ceil(over / r.block_size); amount = blocks * r.unit_amount
      'percent':   amount = over * r.percent_rate / 100
      'tiered':    amount = graduated(over, r.tiers)            // or per-country for sms (Σ by dimensions.sms_country beyond included)
    return [{kind:'overage', meter_key: item.meter_key, quantity: over, unit_amount: r.unit_amount,
             amount: round_minor(amount), period: month,
             usage_breakdown: per_environment(billable rows)}]
```

SMS: included segments are consumed in chronological order; overage segments are priced by `dimensions.sms_country` using the country rate card; the line shows Σ.

### 8.11 Credit drawdown

```pseudo
function apply_credits(inv):
    grants = credit_grant where organization_id = inv.organization_id and remaining_amount > 0
             and voided_at is null and starts_at <= inv.issued_at_or_now and (expires_at is null or expires_at > now)
             order by (meter_keys = '{}') asc, expires_at asc nulls last, priority asc, created_at asc
    for g in grants (FOR UPDATE):
        eligible_lines = lines where amount > 0 and kind matches g.applies_to
                         and (g.meter_keys empty or line.meter_key in g.meter_keys)
        for l in eligible_lines:
            take = min(g.remaining_amount, l.remaining_coverable)
            if take == 0: continue
            inv.lines += {kind:'credit', credit_grant_id:g.id, amount:-take, description:"Credit: " + g.reason}
            g.remaining_amount -= take; l.remaining_coverable -= take
    inv.credits_applied_amount = -Σ credit lines
    update billing_account.credit_balance_amount
```
Committed spend (`contract_commit`): granted at contract start for `committed_spend_amount`, `expires_at = contract_ends_on`. At contract end a `true_up` invoice bills `max(0, committed_spend_amount − Σ amounts consumed)` only if the contract states "pay-as-you-go commit" (default for contracts is prepaid commit invoiced upfront, so no true-up).

### 8.12 Invoice estimate (shown in dashboard)

```pseudo
estimate_next_invoice(sub):
    days_elapsed = now - usage_period_start; days_total = usage_period_end - usage_period_start
    for each metered item: projected = used + used / days_elapsed * (days_total - days_elapsed)   // linear, min 3 days elapsed else used
    base = next period base fees (if base renews at the same boundary) + scheduled change
    return {base, projected_overage_by_meter, credits_available, tax_estimate, total_estimate, confidence: 'low'|'medium'|'high'}
```

### 8.13 Usage alert evaluation (every 15 min and on each aggregator run touching the meter)

```pseudo
for alert in usage_alert where is_muted = false:
    value, base = current_value(alert)    // meter: billable usage month total (optionally env-scoped); entitlement: count; spend: estimate total
    threshold = alert.threshold_type == 'percent_of_included' ? base_included(alert) * alert.threshold_value / 100 : alert.threshold_value
    if value >= threshold and alert.last_triggered_usage_period_start != current_usage_month.start:
        notify(alert); alert.last_triggered_* = ...; emit usage.threshold_reached
        if alert.action == 'cap': alert.cap_active = true; emit quota.exceeded {kind:'spend_cap'}
    at usage-month rollover: cap_active = false
```
Count-limit alerts re-arm when value < 75 % of limit (BR-F03-66).

### 8.14 Billing-provider reconciliation (daily 03:00 UTC)

```pseudo
for inv in billing_invoice where status in ('open','uncollectible') and provider_payment_ref is not null:
    p = adapter.get_payment(inv.provider_payment_ref)
    if p.status == 'succeeded' and inv.status != 'paid': mark_paid(inv, source='reconciliation'); alert_ops('missed webhook')
for pm in billing_payment_method where status in ('active','expiring'):
    sync expiry/status from adapter.get_payment_method (batch, rate-limited)
for e in billing_provider_event where status in ('pending','failed') and attempts < 10: reprocess(e)
report: Σ invoices paid (ours) vs Σ provider payouts per day; discrepancies > €0.01 → ops ticket
```

### 8.15 Inactivity scanner (daily)
```pseudo
for env in environments of orgs where ent['environments.inactivity_suspend_days'] is not null and env.status = 'active':
    last = max(env.last_admin_activity_at, env.last_order_at)      // F02/F04 provide
    n = ent['environments.inactivity_suspend_days']
    if now - last >= n - 7 days and not warned: email owners "environment will be paused"
    if now - last >= n days: F02.environment.set_status(env, 'suspended', reason='inactivity')
    if env.status == 'suspended' and reason == 'inactivity' and suspended_for >= 60 days: F02.environment.schedule_deletion(env)
```

---

## 9. API

All operations are **Admin API, organization-scoped** (input implicitly carries `organization_id` from the org context; F01 `evaluate_org_access` applies). Storefront API exposes nothing from F03. Every operation is also an MCP tool (`plan_list`, `usage_summary`, …) with the same permission. Sensitive operations marked **[step-up]** require a fresh re-authentication (F01 `STEP_UP_REQUIRED`, window 10 min) for user sessions; API keys/PATs cannot perform them unless the key has `org.billing:manage_subscription` and the org setting allows it (default: dashboard-only, see OQ-F03-05).

Read-only and suspended orgs (F02 status) may call **all** F03 operations (BR-F03-63).

### 9.1 Plans & entitlements

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `plan.list` | `{ currency?, interval?, include_addons?: bool }` | `[Plan{ id, key, kind, name, tagline, tier_rank, is_self_serve, trial_days, prices[{id, currency, interval, pricing_model, base_amount, meter_rates[]}], entitlements{key: value} }]` | any authenticated member (also unauthenticated public variant for marketing site) | — | — |
| `plan.get` | `{ key \| id }` | `Plan` | member | — | NOT_FOUND |
| `entitlements.get` | `{ }` | `{ plan_key, trial_plan_key?, values: {key: value}, sources: {key: "plan"\|"addon:<key>"\|"override:<source>"}, version }` | `org.billing:read_usage` or `org.billing:read` | — | — |
| `quota.list` | `{ store_id?, environment_id? }` | `[QuotaRow{ entitlement_key, type, scope{type, id}, limit, current, percent, status: ok\|warning\|at_limit\|over_limit, upgrade_plan_key? }]` | `org.billing:read_usage` | — | — |

Output example (`quota.list`, excerpt):
```json
[
  {"entitlement_key":"stores.max","type":"int","scope":{"type":"organization","id":"org_9a"},"limit":3,"current":3,"percent":100,"status":"at_limit","upgrade_plan_key":"scale"},
  {"entitlement_key":"channels.max","type":"int","scope":{"type":"environment","id":"env_7f"},"limit":10,"current":4,"percent":40,"status":"ok"},
  {"entitlement_key":"orders.monthly.included","type":"metered","scope":{"type":"organization","id":"org_9a"},"limit":5000,"current":4120,"percent":82.4,"status":"warning","overage_rate":{"amount":"0.12","currency":"EUR","per":"order"}}
]
```

### 9.2 Subscription

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `subscription.get` | `{}` | `Subscription{ id, plan{key,name}, price{…}, pricing_model, interval, currency, status, current_period_*, usage_period_*, trial{plan_key, start, end, converts_automatically}?, cancel_at_period_end, scheduled_change?, addons[{plan_key, quantity, unit_amount}], high_tide{months_available, declared_month?}, is_contract, contract{…}? }` | `org.billing:read` or `org.billing:read_usage` | — | — |
| `subscription.preview_change` | `{ plan_key, pricing_model, interval, addons?: [{plan_key, quantity}], immediate?: bool }` | `{ effective_at, scheduled: bool, lines[], subtotal, credits, tax{rate, amount, treatment}, amount_due_now, next_invoice_estimate, entitlement_diff[{key, from, to}], violations[] }` | `org.billing:manage_subscription` | — | INVALID (incompatible add-on, model not allowed), FEATURE_NOT_IN_PLAN |
| `subscription.change` **[step-up]** | preview input + `{ expected_version, payment_method_id?, accept_terms: true, idempotency_key }` | `{ subscription, invoice?, requires_action?: {type: "3ds", client_secret, return_url} }` | `org.billing:manage_subscription` | `subscription.plan_changed` (immediate) / `subscription.updated` (scheduled), `billing.invoice.finalized`, `billing.invoice.paid` | DOWNGRADE_BLOCKED, PAYMENT_METHOD_REQUIRED, PAYMENT_FAILED (details: decline_code), REQUIRED (`billing_account.legal_name`, `address`), CONFLICT, INVALID (`pricing_model_switch_too_soon`), STEP_UP_REQUIRED |
| `subscription.cancel_scheduled_change` | `{ expected_version }` | `Subscription` | `org.billing:manage_subscription` | `subscription.updated` | NOT_FOUND (no scheduled change) |
| `subscription.start_trial` | `{ plan_key }` | `Subscription` | `org.billing:manage_subscription` | `subscription.updated` (`data.trial`) | INVALID (`trial_already_used`, `plan_not_trialable`, `already_on_higher_plan`) |
| `subscription.set_trial_conversion` | `{ convert_automatically: bool }` | `Subscription` | `org.billing:manage_subscription` | `subscription.updated` | STATE_TRANSITION (not trialing), PAYMENT_METHOD_REQUIRED (when true) |
| `subscription.end_trial_now` | `{ convert: bool }` | `Subscription` | `org.billing:manage_subscription` | `subscription.trial_ended` | STATE_TRANSITION |
| `subscription.cancel` **[step-up]** | `{ reason: enum, feedback?: text ≤ 2000, expected_version }` | `Subscription{cancel_at_period_end: true}` | `org.billing:manage_subscription` | `subscription.canceled` (data.at_period_end = true) | STATE_TRANSITION (expired, already canceling), INVALID (contract: cancel via sales) |
| `subscription.reactivate` | `{ expected_version }` | `Subscription` | `org.billing:manage_subscription` | `subscription.reactivated` | STATE_TRANSITION |
| `subscription.declare_high_tide` | `{ usage_month_start: date }` | `Subscription` | `org.billing:manage_subscription` | `subscription.updated` | FEATURE_NOT_IN_PLAN, INVALID (`no_high_tide_left`, `too_late`, `month_in_past`) |
| `subscription.cancel_high_tide` | `{}` | `Subscription` | `org.billing:manage_subscription` | `subscription.updated` | STATE_TRANSITION (month already started) |

`subscription.change` side effects (immediate): finalize `subscription_change` invoice, charge synchronously (timeout 30 s; on timeout the op returns `requires_action: {type: "pending"}` and the dashboard polls), rebuild `subscription_item`s, bump entitlement version, emit events, audit `subscription.change` with before/after plan.

### 9.3 Billing account

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `billing_account.get` | `{}` | `BillingAccount{ legal_name, billing_email, billing_email_cc, address, vat_id, vat_id_status, vat_id_validated_at, tax_treatment, currency, currency_locked, invoice_language, po_number, invoice_memo, collection_method, net_terms_days, default_payment_method_id, credit_balance{amount, currency} }` | `org.billing:read` | — | — |
| `billing_account.update` | any of `legal_name, billing_email, billing_email_cc, address, vat_id (null clears), currency, invoice_language, po_number, invoice_memo`, `expected_version` | `BillingAccount` | `org.billing:write` | `billing_account.updated` (internal + audit) | INVALID (`address.postal_code`, `vat_id` format, `billing_email_cc` > 5), CONFLICT, INVALID (`currency_locked`), INVALID (`vat_country_mismatch`) |
| `billing_account.validate_vat_id` | `{}` | `{ vat_id_status, registered_name?, consultation_ref?, checked_at }` | `org.billing:write` | `billing_account.updated` | VAT_ID_INVALID, RATE_LIMITED (max 10/hour) |

Validation rules: `legal_name` 2–200 chars; `billing_email` valid & ≤ 254; `address` per 01 §5.1 country rules; `vat_id` regex table (excerpt): `PL\d{10}`, `DE\d{9}`, `FR[0-9A-Z]{2}\d{9}`, `NL\d{9}B\d{2}`, `IT\d{11}`, `ES[0-9A-Z]\d{7}[0-9A-Z]`, `GB(\d{9}|\d{12}|GD\d{3}|HA\d{3})`, `EL\d{9}`, `ATU\d{8}`, `BE[01]\d{9}`.

### 9.4 Payment methods

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `payment_method.list` | `{}` | `[PaymentMethod{ id, type, status, is_default, card{brand, last4, exp_month, exp_year}?, sepa{iban_last4, bank_code, mandate_ref}?, created_at }]` | `org.billing:read` | — | — |
| `payment_method.create_setup_session` **[step-up]** | `{ type: card\|sepa_debit, return_url }` | `{ provider, client_secret, publishable_key, session_id, expires_at }` (for provider-hosted fields) | `org.billing:write` | — | INVALID (`sepa_requires_eur`), INVALID (`max_payment_methods`) |
| `payment_method.confirm` | `{ session_id, set_default: bool = true }` | `PaymentMethod` | `org.billing:write` | `billing.payment_method.added`; triggers immediate collection of open invoices if in dunning | PAYMENT_FAILED (setup declined), TOKEN_INVALID (session expired) |
| `payment_method.set_default` | `{ id }` | `PaymentMethod` | `org.billing:write` | `billing_account.updated` | STATE_TRANSITION (not active/expiring) |
| `payment_method.remove` **[step-up]** | `{ id, new_default_id? }` | `{ removed: true }` | `org.billing:write` | `billing.payment_method.removed` | DEPENDENCY (`default_required_for_paid_plan`), NOT_FOUND |

### 9.5 Invoices, credit notes, credits

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `invoice.list` | `{ first, after, filter{status[], kind[], issued_from, issued_to, number}, sort{issued_at\|total_amount, dir} }` | connection of `InvoiceSummary{ id, number, status, kind, issued_at, due_at, total, amount_remaining, currency, period }` | `org.billing:read` | — | — |
| `invoice.get` | `{ id }` | `Invoice{ …, lines[], credit_notes[], payment_attempts[{at, result, decline_code, method_last4}], hosted_url, pdf_url (signed, 5 min) }` | `org.billing:read` | — | NOT_FOUND |
| `invoice.upcoming` | `{}` | estimate per §8.12 (`lines[]`, `total_estimate`, `confidence`) | `org.billing:read` or `org.billing:read_usage` | — | — |
| `invoice.pay` | `{ id, payment_method_id? }` | `{ invoice, requires_action? }` | `org.billing:write` | `billing.invoice.paid` / `billing.invoice.payment_failed` | STATE_TRANSITION (not open/uncollectible), PAYMENT_FAILED |
| `invoice.download_archive` | `{ issued_from, issued_to }` | `{ download_url (zip of PDFs + CSV), expires_at }` (async ≤ 2 min) | `org.billing:read` | — | INVALID (range > 36 months) |
| `invoice.export` | `{ format: csv\|json, issued_from, issued_to }` | `{ download_url }` | `org.billing:read` | — | — |
| `credit_note.list` / `credit_note.get` | `{ invoice_id? }` / `{ id }` | `CreditNote` (+ signed pdf_url) | `org.billing:read` | — | NOT_FOUND |
| `credit_grant.list` | `{ include_expired?: bool }` | `[CreditGrant{ id, kind, original, remaining, applies_to, meter_keys, expires_at, reason }]` | `org.billing:read` | — | — |
| `addon_pack.purchase` **[step-up]** | `{ pack_key: sms_50\|sms_200\|sms_1000\|mcp_100, idempotency_key }` | `{ invoice, credit_grant }` | `org.billing:manage_subscription` | `billing.invoice.paid`, `billing.credit_grant.created` | PAYMENT_FAILED, PAYMENT_METHOD_REQUIRED |

### 9.6 Usage & alerts

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `usage.summary` | `{ usage_month_start?: date (default current) }` | `{ period{start,end}, meters[{ key, name, unit, used, billable, included, percent, overage_quantity, overage_amount_estimate, projected_end_of_month, hard_cap?: bool, cap_active?: bool }], high_tide_active }` | `org.billing:read_usage` | — | — |
| `usage.timeseries` | `{ meter_key, granularity: hour\|day\|month, from, to (≤ 92 days for hour, ≤ 400 days for day), group_by?: environment\|store\|environment_type\|dimension:<name> }` | `{ series[{ group, points[{t, quantity, billable}] }] }` | `org.billing:read_usage` | — | INVALID (range) |
| `usage.breakdown` | `{ usage_month_start?, meter_key? }` | `[{ store{id,name}, environment{id,name,type}, meters{key: {quantity, billable}} }]` | `org.billing:read_usage` | — | — |
| `usage.export` | `{ from, to, granularity: day\|month, format: csv }` | `{ download_url }` | `org.billing:read_usage` | — | — |
| `usage_alert.list` | `{}` | `[UsageAlert]` | `org.billing:read_usage` | — | — |
| `usage_alert.create` | `{ target_type, meter_key?, entitlement_key?, environment_id?, threshold_type, threshold_value, action, notify_billing_contacts, notify_user_ids, notify_in_app }` | `UsageAlert` | `org.billing:write` | — | INVALID (`cap_not_supported_for_meter`, threshold range), UNIQUE (same target+threshold), INVALID (max 50 alerts) |
| `usage_alert.update` | `{ id, …fields, is_muted?, expected_version }` | `UsageAlert` | `org.billing:write` | — | INVALID (system alert: only `is_muted`, recipients editable) |
| `usage_alert.delete` | `{ id }` | `{ deleted }` | `org.billing:write` | — | INVALID (`system_alert`) |
| `usage_alert.lift_cap` | `{ id }` | `UsageAlert{cap_active:false}` | `org.billing:write` | — | STATE_TRANSITION |

### 9.7 Internal operations (service-to-service; not exposed on public API or MCP)

| Operation | Caller | Input | Output | Notes |
|---|---|---|---|---|
| `entitlements.check` | all modules | `{ organization_id, key, requested_delta = 1, scope{store_id?, environment_id?} }` | `OK` or error `PLAN_LIMIT_EXCEEDED` / `FEATURE_NOT_IN_PLAN` | §8.2; p99 < 10 ms (cached values + caller-side count) |
| `entitlements.get_effective` | F04 gateway, F01, F02 | `{ organization_id }` | `{ values, version }` | Cached; push notification `entitlements.changed {organization_id, version}` on change |
| `usage.metered_check` | F15, F19, F04, F09 | `{ organization_id, environment_id, meter_key, quantity, message_category? }` | `OK` / `PLAN_LIMIT_EXCEEDED` / `SPEND_CAP_REACHED` | §8.3 |
| `usage.record` | producers | §8.6 payload (single or batch ≤ 1,000) | `accepted` (async) | Never throws to caller; failures retried by outbox |
| `billing.on_organization_created` | F02 event consumer | `organization.created` | creates billing_account + 14-day trial subscription | idempotent by org id |
| `billing.on_organization_deletion_scheduled` | F02 event consumer | `organization.deletion_scheduled` | cancels subscription, final invoice | BR-F03-44 |
| `billing.on_member_changed` | F02 event consumers (`member.*`, `invitation.*`) | | updates `staff_seats` gauge | |

### 9.8 Platform-admin operations (platform console; actor `platform_role ∈ {support_admin, platform_admin}`; all audited)

| Operation | Input | Role | Notes |
|---|---|---|---|
| `admin.plan.upsert` / `admin.plan.archive` | plan fields, entitlements, prices | platform_admin | BR-F03-02/03 |
| `admin.price.migrate` | `{ from_plan_price_id, to_plan_price_id, effective: next_renewal, notice_days ≥ 30 }` | platform_admin | Bulk migration job with notice emails |
| `admin.entitlement_override.create/revoke` | `{ organization_id, key, value, mode, source, reason, starts_at, expires_at }` | support_admin | Bumps entitlement version |
| `admin.credit_grant.create/void` | `{ organization_id, kind, amount, applies_to, meter_keys, expires_at, reason }` | support_admin (≤ €500), platform_admin (any) | |
| `admin.credit_note.create` | §8.8 input | platform_admin | |
| `admin.invoice.void` / `admin.invoice.mark_uncollectible` / `admin.invoice.mark_paid_out_of_band` | `{ invoice_id, reason, reference? }` | platform_admin | Bank transfer receipts for contracts |
| `admin.subscription.create_contract` | `{ organization_id, contract_reference, starts_on, ends_on, base_amount, interval, meter_rates[], overrides[], committed_spend_amount, collection_method, net_terms_days, auto_renew }` | platform_admin | Creates `plan_price(model=contract)` private to org |
| `admin.dunning.pause/resume` | `{ organization_id, until, reason, paused_retry }` | support_admin | |
| `admin.dunning.approve_stage` | `{ case_id, stage }` | platform_admin | Enterprise manual review |
| `admin.trial.extend` | `{ organization_id, days ≤ 30, reason }` | support_admin | Once per trial |
| `admin.billing_account.set_tax_exempt` | `{ organization_id, note, certificate_ref }` | platform_admin | |

### 9.9 Billing-provider adapter contract (provider-agnostic)

The platform is the **system of record**; the provider is a payment processor and vault (optionally a tax calculator). Adapters implement:

| Adapter operation | Input | Output | Idempotency | Stripe mapping (example) |
|---|---|---|---|---|
| `create_customer` | `{billing_account_id, email, name, address, vat_id}` | `{customer_ref}` | key = `cust:<bac_id>` | `POST /v1/customers` (metadata.billing_account_id) |
| `update_customer` | same | — | key = `custupd:<bac_id>:<version>` | `POST /v1/customers/:id` |
| `create_setup_session` | `{customer_ref, type, return_url}` | `{session_id, client_secret, expires_at}` | key = `setup:<uuid>` | SetupIntent (`usage=off_session`, payment_method_types card/sepa_debit) |
| `get_setup_result` | `{session_id}` | `{status, payment_method{ref, type, card/sepa details, fingerprint}}` | — | retrieve SetupIntent + PaymentMethod |
| `detach_payment_method` | `{payment_method_ref}` | — | key = `detach:<bpm_id>` | `POST /v1/payment_methods/:id/detach` |
| `charge` | `{customer_ref, payment_method_ref, amount, currency, invoice_id, invoice_number, off_session: bool, statement_descriptor}` | `{payment_ref, status: succeeded\|processing\|requires_action\|failed, client_secret?, decline_code?, failure_code?}` | key = `charge:<invoice_id>:<attempt_no>` | PaymentIntent `confirm=true`, `off_session=true` |
| `get_payment` | `{payment_ref}` | `{status, amount_received, failure}` | — | retrieve PaymentIntent |
| `refund` | `{payment_ref, amount, reason, credit_note_id}` | `{refund_ref, status}` | key = `refund:<credit_note_id>` | `POST /v1/refunds` |
| `calculate_tax` (optional) | `{customer address, vat_id, lines[{amount, tax_code}], currency}` | `{lines[{tax_amount, rate, jurisdiction}], treatment}` | key = `tax:<invoice_id>:<hash>` | Stripe Tax Calculation API |
| `verify_webhook` | `{headers, raw_body}` | `{valid, event}` | — | `Stripe-Signature` HMAC verify |

Normalized inbound webhook types consumed (`billing_provider_event.type`):

| Normalized type | Effect | Stripe event |
|---|---|---|
| `payment.succeeded` | mark invoice paid, resolve dunning | `payment_intent.succeeded` |
| `payment.failed` | record attempt, open/advance dunning | `payment_intent.payment_failed` |
| `payment.requires_action` | email "authentication required" with hosted link | `payment_intent.requires_action` |
| `payment.processing` | SEPA pending; invoice stays open, no dunning | `payment_intent.processing` |
| `payment_method.updated` | refresh expiry (card updater) | `payment_method.updated`, `payment_method.automatically_updated` |
| `payment_method.detached` | mark detached | `payment_method.detached` |
| `mandate.updated` | SEPA revoked ⇒ method `failed` | `mandate.updated` |
| `refund.succeeded/failed` | update credit note | `charge.refunded`, `refund.failed` |
| `dispute.opened` | create admin task, email finance; invoice remains paid; if lost → invoice reopened as new `one_off` invoice for disputed amount + fee | `charge.dispute.created/closed` |

Processing: verify signature → insert `billing_provider_event` (dedupe on provider_event_id) → process in a transaction → mark processed. Out-of-order events resolved by comparing provider object `created`/status precedence (`succeeded` beats `failed` for the same payment). Unknown types ⇒ `ignored`.

Platform-level error normalization (`last_failure_code`): `card_declined`, `insufficient_funds`, `expired_card`, `incorrect_cvc`, `authentication_required`, `processing_error`, `lost_card`, `stolen_card`, `do_not_honor`, `sepa_insufficient_funds`, `sepa_account_closed`, `mandate_revoked`, `generic`.

### 9.10 MCP specifics
- Exposed tools (read): `plan_list`, `entitlements_get`, `quota_list`, `usage_summary`, `usage_timeseries`, `usage_breakdown`, `invoice_list`, `invoice_get`, `invoice_upcoming`, `subscription_get` — `readOnlyHint: true`.
- Write tools exposed: `usage_alert_create/update/delete`, `subscription_preview_change` (read-only semantics). `subscription_change`, `subscription_cancel`, `payment_method_*`, `invoice_pay`, `addon_pack_purchase` are **not exposed via MCP** in v1 (money movement and step-up); the tool list returns a hint pointing to the dashboard URL.
- Agentic composite: `quota_preflight { operations: [{key, delta, scope}] }` → returns which would fail, so an agent can plan bulk work (e.g. "create 300 variants").

---

## 10. Events

All F03 events are org-level (envelope `environment_id = null`, `store_id = null`), `subject.type` as listed. Consumers: F02 audit, platform mailer, F25 in-app notifications, F04 org-level webhooks (pending OQ in F04).

| Event | Trigger | Subject | Payload notes |
|---|---|---|---|
| `subscription.created` | billing account bootstrap (trial) | subscription | full Subscription |
| `subscription.updated` | any change incl. scheduled change set/cleared, trial start, High Tide | subscription | `changes` |
| `subscription.plan_changed` | plan/price/model/interval effectively changed | subscription | `from{plan_key, pricing_model, interval}`, `to{…}`, `invoice_id?`, `direction: upgrade\|downgrade` |
| `subscription.trial_will_end` | T−3 days | subscription | `trial_end`, `converts_automatically`, `has_payment_method` |
| `subscription.trial_ended` | trial end | subscription | `outcome: converted\|reverted`, `violations[]` |
| `subscription.canceled` | cancel requested / immediate cancel | subscription | `at_period_end`, `effective_at`, `reason` |
| `subscription.reactivated` | cancellation undone | subscription | |
| `billing.invoice.created` | draft created | billing_invoice | summary (draft, no number) |
| `billing.invoice.finalized` | finalize | billing_invoice | Invoice without lines' usage_breakdown |
| `billing.invoice.paid` | payment succeeded / zero total / out-of-band | billing_invoice | `amount_paid`, `paid_at`, `payment_method{type, last4}` |
| `billing.invoice.payment_failed` | attempt failed | billing_invoice | `attempt_count`, `decline_code`, `next_attempt_at` |
| `billing.invoice.voided` | void | billing_invoice | `reason` |
| `billing.credit_note.created` | credit note issued | billing_credit_note | |
| `billing.credit_grant.created` | grant created | credit_grant | |
| `billing.payment_method.added` | confirmed | billing_payment_method | masked details |
| `billing.payment_method.removed` | removed / auto-detached | billing_payment_method | |
| `billing.payment_method.expiring` | 30 & 7 days before expiry | billing_payment_method | `days_left` |
| `billing.dunning.stage_changed` | stage transition / resolution | dunning_case | `from`, `to`, `next_action_at`, `open_amount` |
| `usage.threshold_reached` | alert fired | usage_alert | see example |
| `quota.exceeded` | hard limit / hard cap / spend cap rejection (rate-limited: ≤ 1 per key per org per hour) | organization | `entitlement_key`, `kind: hard_limit\|hard_cap\|spend_cap`, `limit`, `current`, `actor` |

Example `usage.threshold_reached`:
```json
{
  "id": "evt_2bQ…", "type": "usage.threshold_reached", "schema_version": 1,
  "occurred_at": "2026-12-18T14:05:00Z",
  "organization_id": "org_9a…", "store_id": null, "environment_id": null,
  "actor": { "type": "system", "id": null },
  "subject": { "type": "usage_alert", "id": "ual_5c…" },
  "data": {
    "alert": { "id": "ual_5c…", "is_system": true, "target_type": "meter", "meter_key": "orders",
               "threshold_type": "percent_of_included", "threshold_value": "80" },
    "usage_month": { "start": "2026-12-01T00:00:00Z", "end": "2027-01-01T00:00:00Z" },
    "value": "4003", "included": "5000", "percent": "80.06",
    "projected_end_of_month": "6890",
    "overage_estimate": { "amount": "226.80", "currency": "EUR" },
    "plan_key": "growth"
  },
  "correlation_id": "agg-run-01J…", "causation_id": null
}
```

Example `subscription.plan_changed`:
```json
{
  "type": "subscription.plan_changed",
  "subject": { "type": "subscription", "id": "sub_3k…" },
  "actor": { "type": "user", "id": "usr_1x…" },
  "data": {
    "direction": "upgrade",
    "from": { "plan_key": "starter", "pricing_model": "orders", "interval": "month", "addons": [] },
    "to":   { "plan_key": "growth",  "pricing_model": "orders", "interval": "month",
              "addons": [ { "plan_key": "addon_sso", "quantity": 1 } ] },
    "effective_at": "2026-12-10T09:12:44Z",
    "invoice_id": "bin_8u…", "amount_charged": { "amount": "411.27", "currency": "EUR" },
    "entitlement_diff": [ { "key": "stores.max", "from": 1, "to": 3 }, { "key": "security.sso", "from": false, "to": true } ]
  }
}
```

Example `billing.dunning.stage_changed`:
```json
{ "type": "billing.dunning.stage_changed", "subject": {"type":"dunning_case","id":"dun_4r…"},
  "data": { "from": "grace", "to": "read_only", "organization_status": "read_only",
            "open_amount": {"amount":"358.80","currency":"EUR"}, "open_invoice_ids": ["bin_8u…"],
            "next_action": "enter_suspended", "next_action_at": "2027-01-31T10:00:00Z" } }
```

**Consumed events**

| Event | From | Handling |
|---|---|---|
| `organization.created` | F02 | create billing_account + 14-day trial subscription, system usage alerts |
| `organization.deletion_scheduled` / `organization.deleted` | F02 | BR-F03-44; tombstone billing account (keep invoices) |
| `organization.deletion_canceled` | F02 | If subscription was canceled because of deletion and not yet ended → restore the subscription as `expired` (retention restarts) |
| `member.joined/removed/suspended/reactivated`, `invitation.created/revoked/expired/accepted` | F02 | `staff_seats` gauge |
| `store.created/deleted`, `environment.created/deleted/status_changed` | F02 | `environments` gauge; usage breakdown labels |
| `order.created` (origin filter), `order.paid`, `order.refunded`, `order.cancelled` | F18 | via `usage.record` producers (F18 owns emission; F03 documents expectation) |
| `message.sent` | F19 | `emails`, `sms_segments`, `push_notifications` |

---

## 11. Permissions

| Code | Scope | Description | Default roles (F02) |
|---|---|---|---|
| `org.billing:read` | org | View plan, subscription, billing account, invoices, credit notes, masked payment methods, upcoming invoice | Owner, Admin, Billing manager |
| `org.billing:read_usage` | org | View usage, quotas, entitlements, usage alerts | Owner, Admin, Billing manager, Developer |
| `org.billing:write` | org | Edit billing account (address, VAT, emails), manage payment methods, pay invoices, manage usage alerts & spend caps | Owner, Billing manager |
| `org.billing:manage_subscription` | org | Change plan/add-ons, start/end trial, cancel/reactivate, declare High Tide, buy prepaid packs | Owner, Billing manager |

Notes: Admin role does not get `org.billing:write` by default (separation of duties); Owner always has all. Platform-admin operations (§9.8) are not part of the org permission catalog; they require `user_account.platform_role`.

---

## 12. Dashboard UI

All screens live in the **Organization dashboard** under `Settings → Billing` (F25 shell) with sub-navigation tabs: **Overview · Plans · Usage · Quotas · Invoices · Payment methods · Billing details · Alerts**. Members without `org.billing:read` see only Usage/Quotas/Alerts (if `org.billing:read_usage`); without either, the Billing menu item is hidden. Currency formatting uses the user's locale (F01) with the billing currency.

### 12.1 Global billing banners (shown on every org & store dashboard page, top of content, F25 banner slot)

| Condition | Style | Text (en) | CTA | Visible to |
|---|---|---|---|---|
| Trialing, > 3 days left | info | "You're trialing Growth — 9 days left." | "Choose plan" | billing roles |
| Trialing, ≤ 3 days, no payment method | warning | "Your Growth trial ends in 2 days. Add a payment method to keep Growth features." | "Add payment method" | billing roles; others: "Trial ends in 2 days" (no CTA) |
| Dunning `retrying`/`grace` | warning | "We couldn't charge your card ending 4242 for €358.80. Update your payment method to avoid restrictions on Jan 15." | "Update payment method" / "Pay now" | billing roles; others: "There is a billing issue. Contact your organization owner." |
| Org `read_only` (billing) | error, non-dismissable | "Your organization is read-only because invoice INV-2026-000812 is overdue. Storefronts and checkouts keep working." | "Pay now" | everyone |
| Org `read_only` (plan_limits_exceeded) | error | "Your organization exceeds the Starter plan limits (3 stores of 1). Upgrade or remove resources to restore editing." | "Upgrade" / "Review limits" | everyone |
| Org `suspended` (billing) | error, full-width | "Your organization is suspended. Storefront APIs are disabled. Pay the outstanding €358.80 to restore service immediately." | "Pay now" | everyone |
| Org `pending_deletion` (billing) | error | "Your organization will be deleted on Mar 2, 2027. Pay the outstanding balance to cancel deletion." | "Pay now" | everyone |
| Usage ≥ 100 % of an included meter (paid) | info, dismissable per month | "You've used all 5,000 included orders this month. Additional orders are billed at €0.12." | "View usage" | billing & usage roles |
| Trial hard cap reached | warning | "You've reached 100 test orders this month during your trial. New checkouts are blocked until Jan 1." | "Upgrade" | everyone |
| `cancel_at_period_end` | info | "Your Growth subscription ends on Jan 1. Your organization will become read-only." | "Keep Growth" | billing roles |
| Card expiring ≤ 30 days (default) | info | "Your card ending 4242 expires 12/26." | "Update" | billing roles |

### 12.2 Billing → Overview

Layout: 2-column cards (stacked on < 960 px).

| Card | Content | Actions |
|---|---|---|
| **Current plan** | Plan name + badge (Trial / Canceling / Contract), pricing model ("Orders-based"), interval, price "€299 / month", next renewal date, add-ons list with quantities, scheduled change notice ("Changes to Starter on Jan 1 — Cancel change") | "Change plan" (→ Plans), "Manage add-ons" (modal), "Cancel subscription" (link, → Cancel flow), "Declare High Tide month" (if available) |
| **This month's usage** | Period dates; per billable meter a progress bar `used / included` with % and color (green < 80, amber 80–99, red ≥ 100), overage estimate text | "View usage" |
| **Upcoming invoice** | Estimated total, base, overage by meter, credits, tax, confidence label ("Estimate based on 12 days") | "View details" (drawer with lines) |
| **Payment** | Default method ("Visa •••• 4242, exp 12/26"), billing email, dunning status if any | "Manage" |
| **Credits** | Balance "€150.00", nearest expiry | "View credits" (drawer: credit_grant list) |
| **Recent invoices** | Last 3 invoices: number, date, total, status chip | "View all" |

Initial state during the trial: the Current plan card shows "Starter — trial · N days left · Test-mode payments only" with primary CTA "Choose a plan" (collects billing details and a payment method). After expiry it shows "No active plan — your data is kept until <date>" with the same CTA.

### 12.3 Billing → Plans (compare page)

- Top controls: **Interval toggle** (Monthly / Annual "2 months free"), **Currency** (read-only once locked; selector EUR/USD before first invoice), **Pricing model toggle** for Growth/Scale ("Per order" / "% of GMV") with tooltip explaining both and a calculator.
- 5 plan columns: name, tagline, price (annual shows per-month equivalent + "billed €2,990 yearly"), CTA button state:
  - current plan → disabled "Current plan";
  - higher tier → "Upgrade" (primary) or "Start trial" (secondary, if eligible);
  - lower tier → "Downgrade";
  - Enterprise → "Contact sales" (opens form: name prefilled, company size select, expected monthly orders, message textarea ≤ 2,000; submits to platform CRM).
- Feature matrix below: grouped rows (Stores & environments, Team & security, Commerce limits, Usage included, Overage, Automation & loyalty, Developer, Support & SLA) rendered from `plan.list` entitlements; ✔/✗/number/"Unlimited"/"Add-on"; tooltip per row from key registry description.
- **Cost calculator** panel: inputs `Expected orders / month` (int), `Expected GMV / month` (money), `API calls / month` (int, prefilled from last month), `Emails / month`; output estimated monthly cost per plan & model with cheapest highlighted.

### 12.4 Change-plan modal (checkout)

Opened by Upgrade/Downgrade/Manage add-ons. Steps in one modal (width 720):

1. **Configure**: plan (radio cards), pricing model (radio, only allowed models), interval (radio), add-ons list (checkbox + quantity stepper 1..max, price per unit, compatible only). Live call to `subscription.preview_change` (debounced 400 ms).
2. **Review**:
   - "Effective": "Immediately" or "On Jan 1, 2027 (end of current period)".
   - Line table: description, period, amount (proration credits negative, green).
   - Subtotal, credits applied, VAT line ("VAT 23 %" / "Reverse charge" / "No VAT"), **Due today** (bold).
   - Entitlement diff list: "Stores 1 → 3", "SSO ✗ → ✔"; for downgrades losses are red.
   - **Violations** (downgrade): blocking alert listing each violation with remediation and deep links ("Manage stores", "Manage members"); Confirm disabled.
   - Billing details completeness check: if `legal_name`/`address` missing → inline mini-form (legal name text, country select, address fields, VAT ID text with "Validate" button).
   - Payment method: select from existing (radio list) or "Add new card/SEPA" (provider-hosted element embedded).
   - Checkbox "I agree to the Terms of Service and authorize charges" (required).
3. **Confirm** → step-up dialog if required (F01) → `subscription.change`.
   - `requires_action` → provider 3-DS challenge in modal → poll; success → success screen "You're on Growth" with "what's new" list.
   - Errors: `PAYMENT_FAILED` → inline red message mapped from decline code ("Your card was declined. Try another card."), keep modal open; `DOWNGRADE_BLOCKED` → re-render violations; `CONFLICT` → "Your subscription changed in another session. Review again." + refresh preview.

### 12.5 Cancel flow (full-page wizard, `org.billing:manage_subscription`)

1. **Reason**: radio list (cancellation_reason enum, localized labels) + optional feedback textarea (≤ 2,000; counter).
2. **Offers** (conditional): reason `too_expensive` → offer downgrade to a lower plan (button opens change modal); `temporary` → note that data is kept for 30 days after the plan ends; `missing_features` → link to roadmap/contact.
3. **Consequences**: what changes on <period end>: the subscription ends and the organization becomes read-only; live payments disabled; data kept for the retention period (BR-F03-24); links: "Export organization data" (F02), "Download all invoices" (`invoice.download_archive`).
4. **Confirm**: type the organization slug to confirm (exact match, case-sensitive; error "The slug doesn't match"), step-up → `subscription.cancel`. Success page with "Keep my subscription" button (reactivate) until period end.

### 12.6 Billing → Usage

- Header: usage-month selector (current + previous 12 months; dropdown "Dec 1 – Dec 31, 2026 (current)"), environment filter (multi-select: All / production only / specific stores & environments), "Export CSV" button (`usage.export`).
- **Meter cards grid**: one card per billable meter: name, used / included, % bar, overage quantity & estimated cost, projected end-of-month (dashed marker on bar), cap/hard-cap badge, High Tide badge (api_calls).
- **Chart** (select meter via tabs): daily stacked bars by environment (or by environment type toggle), cumulative line vs included threshold (horizontal line) and projected line; hover tooltip per day per environment; granularity toggle Day/Hour (hour only for ≤ 7-day ranges).
- **Breakdown table** (`usage.breakdown`): columns Store, Environment (name + type chip), Orders, GMV, API calls, MCP calls, Emails, SMS, Push, Storage GB; sortable by any numeric column; non-production rows show "billed × factor" tooltip; totals row.
- Empty state (no usage yet): illustration + "No usage recorded this month yet. Usage appears within 15 minutes of activity."
- Data freshness label: "Updated 4 min ago" (max `usage_record.updated_at`).

### 12.7 Billing → Quotas

Table (`quota.list`), grouped by scope (Organization, then each Store → Environment):

| Column | Content |
|---|---|
| Limit | Human name of entitlement key + info tooltip |
| Scope | Organization / store name / environment name + type |
| Usage | `current / limit` (or "Unlimited") |
| Progress | bar with color thresholds |
| Status | chip: OK · Warning (≥ 80 %) · At limit · Over limit (after downgrade) |
| Action | "Upgrade to Scale" (if `upgrade_plan_key`) or "Contact sales" |

Filters: status (multi), scope type. Sort: percent desc (default). Feature flags section below: list of boolean entitlements with ✔/✗ and source ("Plan", "Add-on: SSO", "Contract override until Jun 30, 2027").

### 12.8 Billing → Invoices

- **List**: columns Number (link), Issued, Period, Kind ("Subscription", "Plan change", "One-off", "Final"), Total, Remaining, Status chip (Draft hidden from non-platform users; Open/Paid/Void/Uncollectible; Overdue = open & past due, red), Actions (Download PDF, Pay now if open).
  - Filters: status (multi), kind, issued date range, number search. Sort: issued (default desc), total.
  - Bulk: select rows → "Download PDFs (zip)"; header button "Export CSV".
  - Empty state: "No invoices yet. Your first invoice will appear at the end of your first billing period."
- **Detail** (route `/billing/invoices/:id`): header (number, status, issued, due, paid date), seller & buyer blocks (from snapshots), PO number, line table (description, period, qty, unit price, amount) with expandable overage lines showing per-environment breakdown, credits, tax with treatment note, total, amount paid, remaining; payment attempts timeline (date, method, result, decline reason); related credit notes; buttons: Download PDF, Pay now (opens method picker modal → `invoice.pay`), Copy hosted link.
- Credit notes appear in a sub-tab "Credit notes" with the same list pattern.

### 12.9 Billing → Payment methods

- List of cards/SEPA: icon, brand + last4 (or "SEPA •••• 1234, BIC"), expiry (red if expired, amber if expiring), status chip, "Default" badge; row menu: Set as default, Remove (confirm dialog: "Remove Visa •••• 4242? This cannot be undone.").
- "Add payment method" button → modal with tabs Card / SEPA Direct Debit (SEPA only for EUR): provider-hosted fields (card number, expiry, CVC, cardholder name; or IBAN + account holder name + email), mandate text for SEPA ("By providing your IBAN and confirming this payment, you authorize …"), checkbox "Set as default" (checked). Errors from provider shown inline.
- Enterprise with bank transfer: read-only card "Pay by bank transfer — net 30" with bank details (IBAN, BIC, reference = invoice number).
- Empty state: "No payment method on file. Add one to upgrade or to keep your trial features."

### 12.10 Billing → Billing details (form, `org.billing:write`; read-only for `org.billing:read`)

| Field | Editor | Validation / message |
|---|---|---|
| Legal / company name | text | required for paid plans; 2–200 chars: "Enter your company's legal name." |
| Billing email | email | required; "Enter a valid email address." |
| Additional recipients | tag input (emails) | ≤ 5: "You can add up to 5 recipients." |
| Country | searchable select | required; changing country re-validates VAT ID |
| Address line 1 / 2, City, Postal code, State/Region | text / select (country_area per country) | per-country rules: "Enter a valid postal code for Poland (00-000)." |
| VAT ID | text with prefix hint, "Validate" button, status chip (Valid ✓ name from VIES / Invalid / Pending / VIES unavailable — we'll retry) | format error: "This doesn't look like a valid Polish VAT ID (PL followed by 10 digits)."; mismatch: "The VAT ID country must match your billing country." |
| Currency | select (EUR, USD) | disabled after first invoice with tooltip "Currency can't be changed after your first invoice." |
| Invoice language | select | |
| PO number | text ≤ 64 | |
| Invoice note | textarea ≤ 500 | |

Save bar sticky at bottom (Save / Discard); optimistic locking conflict → "Billing details were changed by someone else. Reload to see the latest version."
Tax treatment info box: "Invoices will include VAT at 23 %" / "Reverse charge applies (valid EU VAT ID)" / "No VAT (outside EU)".

### 12.11 Billing → Alerts

- List: Target ("Orders — 80 % of included", "Estimated invoice ≥ €1,000", "SMS — cap at 5,000 segments"), Scope (All environments / env name), Action (Notify / Notify & cap), Recipients summary, Last triggered, Muted toggle; system alerts tagged "Default" (no delete).
- "New alert" drawer: Target type (segmented: Meter / Limit / Spend), Meter (select billable meters) or Limit (select count keys) , Environment (optional select), Threshold type (Percent of included / Absolute), Value (number; % 1–1000 or absolute with unit suffix), Action (Notify / Cap — only for cappable meters; explanation "When reached, marketing sends stop until next month. Transactional messages are never blocked."), Recipients (billing contacts toggle, member multi-select filtered to `org.billing:read_usage`, in-app toggle). Validation: "Enter a value between 1 and 1000 %.", "Caps are only available for marketing email, SMS, push and MCP calls."
- Active cap row shows "Cap active since Dec 18" with "Lift cap" button.
- Empty (only defaults): hint "Default alerts notify you at 80 % and 100 % of each limit."

### 12.12 High Tide modal
Month picker (next 12 months, disabled months already used/past), remaining allowance "1 of 1 High Tide months left in the next 12 months", explanation of effects (API calls & rate limits ×3, no API overage up to 3×), Confirm → `subscription.declare_high_tide`. Cancel available before the month starts.

### 12.13 Platform admin console (internal; platform_role)
Org billing view: subscription, entitlements with sources, overrides (create/revoke form: key select, value editor typed by key, mode, source, reason (required), start/expiry date pickers), credit grants (create/void), invoices (void, mark uncollectible, mark paid out-of-band with reference), credit notes (line picker with amounts), dunning case (stage timeline, pause/resume with until date & reason, approve stage), provider events log (filter by type/status, reprocess).

### 12.14 Platform billing emails (platform mailer, invoice language; sender `billing@<platform>`)

| Template key | Trigger | Recipients | Key content |
|---|---|---|---|
| `billing.welcome_paid` | first paid subscription | billing + owners | plan, next renewal |
| `billing.invoice_paid` | invoice paid (amount > 0) | billing + cc | PDF attached, number, total |
| `billing.invoice_issued` | send_invoice finalization | billing + cc | PDF, due date, bank details |
| `billing.payment_failed` | dunning day 0 | billing + cc + owners | amount, decline reason, update link, restriction date |
| `billing.payment_failed_reminder` | day 3, 21 | same | |
| `billing.access_restriction_warning` | day 7, 12 | same | read-only date |
| `billing.account_read_only` | day 14 | same | how to restore |
| `billing.account_suspended` | day 30 | same | storefronts disabled |
| `billing.deletion_warning` | day 45 | same | deletion date, export link |
| `billing.deletion_scheduled` | day 60 | same | |
| `billing.payment_action_required` | 3-DS needed off-session | billing + owners | hosted authentication link (valid 7 days) |
| `billing.card_expiring` | 30 & 7 days | billing | |
| `billing.trial_started` / `billing.trial_ending` (T−7, T−3, T−1) / `billing.trial_ended` | trial lifecycle | owners + billing | |
| `billing.plan_changed` | plan change | billing + owners | before/after, proration |
| `billing.downgrade_postponed` | BR-F03-09 | owners | violations |
| `billing.subscription_canceled` / `billing.subscription_ended_moved_to_free` | cancel / period end | owners + billing | |
| `billing.renewal_upcoming` | annual 30/7 days, contract 90/60/30 | billing + owners | |
| `billing.usage_threshold` | usage alert | alert recipients | meter, %, projection |
| `billing.spend_cap_reached` | cap | alert recipients + owners | which sends stopped |
| `billing.vat_id_invalid` | VAT turned invalid | billing | |
| `billing.environment_inactive_warning` / `billing.environment_paused` | inactivity | owners | resume link |
| `billing.price_change_notice` | price migration | owners + billing | old/new price, effective date |

---

## 13. Edge cases & failure modes

| # | Case | Handling |
|---|---|---|
| E1 | Provider outage during `subscription.change` | Charge call times out → return `requires_action: pending`; reconciliation/webhook decides; entitlements change only on success; idempotency key prevents double charge on retry. |
| E2 | Duplicate / out-of-order provider webhooks | Dedupe by provider_event_id; precedence rule (§9.9). |
| E3 | Off-session charge needs 3-DS | Invoice stays open, email `billing.payment_action_required`, counts as failed attempt for dunning (timeline continues) — authentication success resolves. |
| E4 | SEPA debit fails after 5 business days, invoice already marked `processing` | Invoice never marked paid while `processing`; failure starts dunning with `started_at` = failure time. If a SEPA charge fails after we marked paid (late return/chargeback) → reopen as new `one_off` invoice "Returned debit for INV-…" + provider fee pass-through €7.50. |
| E5 | Upgrade then downgrade in same period | Downgrade is scheduled; upgrade proration already charged; no refund. Cancelling a scheduled downgrade is free. |
| E6 | Scheduled downgrade + violation appears later | Postpone one period (BR-F03-09). |
| E7 | Plan change while in dunning | Upgrades blocked (`PAYMENT_FAILED` details `open_invoices`) until open invoices are paid; downgrades & cancel allowed. |
| E8 | Billing anchor on 31st | Last-day rule (BR-F03-07). |
| E9 | Usage events arrive after invoice finalization | Billed next month as `prior_period_usage` line labelled with original month. |
| E10 | Region down; usage shipper backlog | Events carry occurred_at; finalize delayed for orgs whose regions report shipper lag > 1 h (finalize_after extended up to 72 h, then finalize with what we have; rest becomes prior-period usage). |
| E11 | Clock skew in producer | Clamp future occurred_at (§8.6). |
| E12 | GMV in a currency without FX rate | Previous business day; if none within 7 days, dead-letter & ops alert; GMV meter billed without it then corrected next month. |
| E13 | Refund larger than month's GMV | Month floored at 0; no carry of negative GMV to future months. |
| E14 | Environment deleted mid-month | Its usage remains in breakdown with "(deleted)" label. |
| E15 | Org transfers ownership | Billing account unchanged; new owner gets billing emails as owner. |
| E16 | VAT ID becomes invalid between invoices | Next invoice charged with VAT; email. |
| E17 | VIES down at finalization | Use last known status if validated within 30 days; otherwise standard VAT. |
| E18 | Currency change request after first invoice | `INVALID currency_locked`; support path. |
| E19 | Trial abuse via new orgs | Fingerprint + owner checks (BR-F03-20); support can override. |
| E20 | Trial org hits order hard cap during Black Friday test | Only new checkouts blocked; in-flight checkouts complete; banner. |
| E21 | Entitlement override expires leaving over-limit resources | Resources kept; creation blocked; quota status `over_limit`; email 7 days before expiry. |
| E22 | Concurrent creates at limit | Advisory lock (§8.2). |
| E23 | Payment succeeds for invoice already voided | Auto-create account credit (`credit_grant kind=goodwill`, reason "Payment on voided invoice") and alert finance. |
| E24 | Chargeback on platform invoice | Admin task; if lost, new one_off invoice for amount + €15 fee; repeated chargebacks (≥ 2/12 months) → require bank transfer prepayment (admin decision). |
| E25 | Org deleted with open invoices | Collections continue on final invoices; invoices retained 10 years. |
| E26 | Org restored (F02 cancel deletion) after subscription canceled for deletion | Restore subscription as `expired`; previous plan not restored automatically; the owner must choose a plan. |
| E27 | Tiny amounts (< €0.50) | Carried forward (BR-F03-43). |
| E28 | Annual plan downgraded to monthly | Scheduled at annual period end; usage months unchanged. |
| E29 | Enterprise contract ends without renewal | 30 days before: renewal email; at end: subscription moves to Scale list price (if within Scale limits) else stays on contract terms month-to-month at list price + overrides kept 30 days, sales task created. |
| E30 | Status set for abuse while in dunning | Payment resolves dunning but does not lift abuse status (BR-F03-50). |
| E31 | Meter added to a plan later | Existing subscriptions get metered item at next period start (no retroactive billing). |
| E32 | High Tide declared then plan downgraded below Growth | Declaration canceled at downgrade effective date if month not started; if started, honored until month end. |

### 13.1 Organization status effects driven by F03 (refinement of shared contract F)

| Capability | active | read_only (billing / trial / plan_limits) | suspended (billing) |
|---|---|---|---|
| Storefront API (reads, cart, checkout create/complete, customer account) | ✔ | ✔ | ✗ `ENVIRONMENT_SUSPENDED` (503) |
| Checkout completion & payment webhooks from PSPs | ✔ | ✔ | ✗ (PSP webhooks accepted & stored, processed on restore) |
| Admin reads (all modules), dashboard browsing, exports, GDPR requests | ✔ | ✔ | ✔ |
| Order operations: confirm, fulfill, cancel, refund, returns, notes, draft-order completion of existing drafts | ✔ | ✔ | ✗ (read only) — refunds ✔ (to protect shoppers) |
| Inventory adjustments | ✔ | ✔ (operational) | ✗ |
| Catalog, settings, channels, discounts, content, automations config, integrations config writes | ✔ | ✗ `ORG_READ_ONLY` | ✗ `ORG_SUSPENDED` |
| Transactional messages (order/shipping/auth) | ✔ | ✔ | ✗ (queued 30 days, sent on restore if still relevant ≤ 72 h old; else dropped) |
| Marketing sends (broadcasts, journeys) | ✔ | ✗ (journeys pause new steps; enrollments wait) | ✗ |
| Outbound webhooks delivery | ✔ | ✔ | ✗ paused (events retained per F04 retention, delivered on restore) |
| Create stores/environments, invitations, API keys | ✔ | ✗ | ✗ |
| Member removal/suspension, role reduction, SSO/SCIM deprovisioning | ✔ | ✔ | ✔ |
| Billing operations (F03 all), plan upgrade | ✔ | ✔ | ✔ |
| Organization deletion request (F02) | ✔ | ✔ | ✔ |
| Environment resume / config writes in non-production | ✔ | ✗ | ✗ |

---

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Latency | `entitlements.check` p99 < 10 ms (excluding caller count query); `entitlements.get_effective` p99 < 5 ms from cache; `usage.metered_check` p99 < 5 ms; `usage.summary` p95 < 500 ms; `subscription.preview_change` p95 < 800 ms (excluding provider tax call, ≤ 2 s total). |
| Freshness | Usage visible in dashboard ≤ 15 min after occurrence (p95); fast counters for hard caps ≤ 10 s. |
| Throughput | Ingestion ≥ 50,000 usage events/s platform-wide (gateway batching keeps API-call events ≈ 1 per node per 10 s per env). |
| Correctness | Each usage event counted exactly once (idempotency); invoice totals satisfy `total = Σ lines − credits + tax` exactly (rounded components). Daily reconciliation diff = 0. |
| Availability | Billing control plane outage must never affect storefront/checkout: all in-path checks (`entitlements.check`, `metered_check`) **fail open** using last cached values (≤ 24 h old) and log; if cache empty, allow and flag. Rate-limit values default to plan cache. |
| Security | PCI DSS SAQ-A scope only (provider-hosted fields); no PAN/IBAN stored; provider secrets in KMS (`secret_ref`); webhook signatures verified; hosted invoice tokens 256-bit, invoice PDFs via signed URLs (5 min); step-up for money-moving/sensitive ops; all mutations audited (F02) with before/after. |
| Privacy | `usage_event` & `usage_record` contain no PII (IDs, counts, coarse dimensions only) — permits cross-region aggregation (T-4). Billing contacts' emails are org data stored in control-plane region (EU by default; US orgs in US control plane — see OQ-F03-04). |
| Retention | Invoices, credit notes, lines, buyer/seller snapshots: 10 years. `usage_event`: 13 months. `usage_record` hour: 92 days; day: 25 months; usage_month: 10 years. `billing_provider_event`: 400 days. `dunning_case`: 10 years. |
| Partitioning | `usage_event`, `usage_record` monthly partitions; hot partitions on fast storage. |
| Idempotency | All write ops accept `Idempotency-Key` (24 h, 01 §11); provider calls use deterministic keys (§9.9). |
| Auditability | Every plan change, override, credit, invoice void/credit note, dunning pause, status change emits audit entries with actor & reason. |
| i18n | Invoices & billing emails in en, de, pl, fr, es; amounts formatted per invoice language; legal texts per seller entity. |
| Accessibility | Billing UI WCAG 2.2 AA; charts have table alternatives. |
| Observability | Metrics: ingestion lag, aggregator lag, invoices finalized/failed, payment success rate by method, dunning stage counts, entitlement cache hit ratio, fail-open count (alert > 0 for 5 min). |

---

## 15. Acceptance criteria

- **AC-F03-01** Given a new organization is created, When `organization.created` is processed, Then a billing account (currency per creator country) and a `trialing` subscription (14 days, no payment method) exist, and default 80 %/100 % usage alerts are created.
- **AC-F03-02** Given an org on Starter with 1 store, When a member with `org.stores:write` creates a second store, Then the operation fails with `PLAN_LIMIT_EXCEEDED` and `details = {entitlement_key: "stores.max", limit: 1, current: 1, requested: 1, plan_key: "starter", upgrade_plan_key: "growth"}`.
- **AC-F03-03** Given two concurrent store creations at `limit − 1`, When both commit, Then exactly one succeeds.
- **AC-F03-04** Given Starter monthly (€49) on day 10 of a 31-day period, When upgrading to Growth monthly orders-based, Then the preview shows −€33.19 and +€202.55 proration lines, and on confirmation a `subscription_change` invoice is finalized and charged, entitlements change immediately and `subscription.plan_changed` (direction upgrade) is emitted.
- **AC-F03-05** Given an upgrade whose charge requires 3-D Secure, When the user does not authenticate within 23 h, Then the change is abandoned, the draft invoice discarded and the previous plan remains.
- **AC-F03-06** Given Growth with 3 stores, When requesting a downgrade to Starter, Then `DOWNGRADE_BLOCKED` lists `stores.max` (current 3, limit 1) with remediation.
- **AC-F03-07** Given a scheduled downgrade to Starter valid at request time, When at period end a third store exists, Then the downgrade is postponed one period, owners are emailed and `subscription.updated` carries `scheduled_change.blocked_reason`.
- **AC-F03-08** Given an org that never trialed, When starting a Growth trial, Then effective entitlements equal Growth (except `payments.live_mode` without card) and `trial_end` = start + 14 days; a second trial attempt fails with `INVALID trial_already_used`.
- **AC-F03-09** Given a new organization whose trial ends with no payment method, When the trial ends, Then the subscription is `expired` and `organization.set_status(read_only, no_active_plan)` is requested; choosing a plan with a payment method restores `active` within 1 minute.
- **AC-F03-10** Given a billing account in DE with VAT ID `DE123456789` valid in VIES and seller in PL, When an invoice is finalized, Then `tax_treatment = reverse_charge`, tax 0 and the reverse-charge note is printed; the VIES consultation ref is in `buyer_snapshot`.
- **AC-F03-11** Given a PL billing account without VAT ID, When finalized, Then 23 % VAT is applied.
- **AC-F03-12** Given an invoice was finalized, When any attempt to edit its lines is made, Then it is rejected; only a credit note can reduce it.
- **AC-F03-13** Given invoices finalized on Jan 1 and Jan 2, 2027 as the first of the year, Then numbers are `INV-2027-000001` and `INV-2027-000002` with no gaps even when a draft is discarded.
- **AC-F03-14** Given the same `usage.record` (same idempotency key) is delivered 3 times, Then usage increases by 1.
- **AC-F03-15** Given 6,200 production orders and 300 staging orders in a usage month on Growth orders model, Then the overage line is 1,200 × €0.12 = €144.00 and staging orders are shown in the breakdown with billable 0.
- **AC-F03-16** Given Growth GMV model with €180,000 net GMV, Then overage = (180,000 − 100,000) × 0.40 % = €320.00, and API included = max(10,000,000, 50 × 180,000 = 9,000,000) = 10,000,000.
- **AC-F03-17** Given a usage event for November arrives after November's invoice was finalized, Then it is billed on December's invoice as a `prior_period_usage` line.
- **AC-F03-18** Given orders usage reaches 80 % of included, Then exactly one `usage.threshold_reached` event and one email per usage month are produced.
- **AC-F03-19** Given a Growth org exceeds included orders, When a shopper completes checkout, Then checkout completion succeeds (never blocked) and overage accrues.
- **AC-F03-20** Given an org in its trial with 100 orders this month, When a storefront calls `checkout.create`, Then it fails with `PLAN_LIMIT_EXCEEDED` (`orders.monthly.hard_cap`); and a checkout created earlier can still be completed.
- **AC-F03-21** Given an SMS spend cap of 5,000 segments reached, When a broadcast SMS is sent, Then it fails with `SPEND_CAP_REACHED`; When an order-shipped SMS (transactional) is sent, Then it is delivered.
- **AC-F03-22** Given a card payment fails on day 0, Then the subscription is `past_due`, a dunning case `retrying` exists, retries occur on days 1, 3, 5, 7, and on day 14 the org status becomes `read_only` (reason `billing_past_due`).
- **AC-F03-23** Given an org in `read_only` for billing, When a staff user fulfills an order, Then it succeeds; When they edit a product, Then `ORG_READ_ONLY`.
- **AC-F03-24** Given an org `suspended` for billing, When the owner adds a new card, Then all open invoices are charged immediately and on success the org returns to `active` within 5 minutes and storefront API works again.
- **AC-F03-25** Given a dunning case reaching day 60, Then F02 deletion is scheduled with reason `billing_unpaid`; payment on day 70 cancels deletion and restores `active`.
- **AC-F03-26** Given org status `read_only` with reason `abuse`, When the dunning case resolves by payment, Then the status is not changed by F03.
- **AC-F03-27** Given a €100 promotional grant expiring in 10 days and a €500 prepaid grant without expiry, When an invoice with €300 overage is finalized, Then €100 promotional is applied first, then €200 prepaid; credits reduce the taxable amount.
- **AC-F03-28** Given an enterprise contract with `entitlement_override stores.max = 40`, Then `entitlements.get` shows 40 with source `override:contract`, and revoking the override restores the plan value within 60 s.
- **AC-F03-29** Given `subscription.cancel`, Then `cancel_at_period_end = true`; at period end the subscription is `expired` and a final usage invoice for the last month is issued; `subscription.reactivate` before period end clears the flag.
- **AC-F03-30** Given an organization deletion is scheduled, Then the subscription is canceled immediately and a `final` invoice for unbilled usage is created and charged.
- **AC-F03-31** Given Growth org declared December as High Tide, When 25 M API calls occur in December (included 10 M), Then no API overage is billed (≤ 30 M) and rate limits are ×3 during December.
- **AC-F03-32** Given a provider webhook with invalid signature, Then it is stored with `signature_valid = false`, not processed, and returns HTTP 400.
- **AC-F03-33** Given the billing control plane is unreachable, When a storefront creates a checkout on a paid plan, Then the request succeeds (fail-open) and a fail-open metric is incremented.
- **AC-F03-34** Given a member with only `org.billing:read_usage`, When opening Billing, Then Usage, Quotas and Alerts (read-only) are visible and Invoices/Payment methods are hidden; `invoice.list` returns `PERMISSION_DENIED`.
- **AC-F03-35** Given an environment of an org with `environments.inactivity_suspend_days = 30` (override) and no activity for 30 days, Then it is suspended (inactivity) after a warning at day 23, and "Resume" restores it within 5 minutes.
- **AC-F03-36** Given a valid EU VAT ID entered while VIES is down, Then status is `unavailable`, retried every 6 h, and becomes `valid` when VIES responds without user action.
- **AC-F03-37** Given an annual Growth subscription, Then the base fee is invoiced yearly in advance and overage is invoiced monthly in arrears.
- **AC-F03-38** Given a credit note with settlement `refund` for €50 on a paid invoice, Then a provider refund is created with idempotency key `refund:<credit_note_id>` and `CN-YYYY-NNNNNN` numbering is used.

---

## 16. Build slices

| Slice | Name | Contents | Depends on |
|---|---|---|---|
| **F03.1** | Catalog & entitlement engine | Tables `plan`, `plan_price`, `plan_price_meter_rate`, `plan_entitlement`, `usage_meter`, `entitlement_override`; seed §6.1/§5.16; key registry; `resolve_entitlements` with cache/versioning; internal `entitlements.check`, `entitlements.get_effective`; counter-provider registry; `plan.list/get`, `entitlements.get`, `quota.list` (with counters registered so far) | F02.1 (organization) |
| **F03.2** | Billing account & VAT | `billing_account`, bootstrap on `organization.created`, `billing_account.get/update/validate_vat_id`, VIES client with retry scheduler, tax-treatment resolver (EU table) | F03.1 |
| **F03.3** | Provider adapter & payment methods | Adapter interface + Stripe implementation, `billing_payment_method`, `billing_provider_event` webhook endpoint, setup sessions, confirm/remove/set default, expiry scanner, emails `card_expiring` | F03.2 |
| **F03.4** | Subscriptions core | `subscription`, `subscription_item`; 14-day trial default; preview/change with proration; downgrade validation; scheduled changes; add-ons; trials (start/convert/revert); `incomplete` handling; events | F03.1, F03.3 |
| **F03.5** | Usage ingestion & aggregation | `usage_event`, `usage_record`; `usage.record` internal API + regional shipper contract; dedupe; aggregator (hour/day/usage_month); gauges; FX conversion for GMV; late-event attribution; corrections | F03.1, F02 environment |
| **F03.6** | Meter producers wiring | Producer hooks: F18 orders/gmv, F04 api_calls/mcp_calls (gateway batching), F19 emails/sms/push, F09 storage gauge, F02 seats/environments gauges, F19 active journeys | F03.5 + respective module slices (can be split per producer) |
| **F03.7** | Invoicing engine | `billing_invoice`, `billing_invoice_line`; cycle closing, finalization (gapless numbering, tax, snapshots), PDF rendering, hosted invoice page, zero/minimum-amount rules, invoice list/get/pay/archive/export, `invoice.upcoming` estimate | F03.4, F03.5 |
| **F03.8** | Collection & dunning | Charging (`charge` adapter), payment webhooks → invoice state, `dunning_case`, timelines, retry scheduler, emails, `organization.set_status` integration, resolution, deletion scheduling, enterprise manual review | F03.7, F02 org status ops |
| **F03.9** | Quota enforcement & alerts | `usage.metered_check` with fast counters, hard caps, spend caps, `usage_alert` (system + custom), evaluation job, `usage.threshold_reached`, `quota.exceeded`, banners data, `quota_preflight` MCP tool | F03.1, F03.5 |
| **F03.10** | Credits, credit notes & contracts | `credit_grant`, drawdown in finalization, prepaid packs purchase, `billing_credit_note` + refunds, enterprise contract creation, committed spend & true-up, admin ops §9.8 | F03.7 |
| **F03.11** | Cancellation, High Tide & lifecycle | Cancel/reactivate, expiry at period end, org-deletion consumer & final invoice, High Tide declare/cancel & effects, inactivity scanner (F02 env status calls), price migration job | F03.4, F03.8 |
| **F03.12** | UI: Overview, Plans, Change-plan modal, Cancel flow, banners | §12.1–12.5, 12.12 | F03.4, F25 shell |
| **F03.13** | UI: Usage, Quotas, Alerts | §12.6, 12.7, 12.11 | F03.5, F03.9 |
| **F03.14** | UI: Invoices, Payment methods, Billing details | §12.8–12.10 | F03.2, F03.3, F03.7 |
| **F03.15** | Reconciliation & platform admin console | §8.14 job, §12.13 console, ops metrics & alerts | F03.8, F03.10 |

Parallelization: F03.2/F03.5 after F03.1 in parallel; F03.3 ∥ F03.5; F03.12–14 can start against mocked APIs once the operation contracts (§9) are fixed.

---

## 17. Open questions

| # | Question | Proposed default |
|---|---|---|
| OQ-F03-01 | F02 `organization.status_reason` lacks a value for "exceeds plan limits after trial/cancellation". | Add `plan_limits_exceeded` to F02 enum (used by BR-F03-22) and `no_active_plan` (used by BR-F03-24: trial ended or plan cancelled). |
| OQ-F03-02 | NEW tables not in registry: `plan_price_meter_rate` (G), `usage_event` (O, partitioned), `billing_credit_note` (O, `bcn`), `usage_alert` (O, `ual`), `dunning_case` (O, `dun`), `billing_provider_event` (G). Add to 02-entity-registry §2 F03. | Accept. |
| OQ-F03-03 | New domain error code `SPEND_CAP_REACHED` (not in shared contract D) — add to F04 error catalog. | Accept. |
| OQ-F03-04 | Control-plane residency: single global billing DB (EU) vs. per-geo control planes for US enterprise customers requiring US-only billing data. | v1 single EU control plane; enterprise US control plane in v2. |
| OQ-F03-05 | Allow API keys / PATs to change plans or pay invoices (automation by agencies)? | v1: dashboard-only for money-moving ops; read ops available to keys with `org.billing:*`. |
| OQ-F03-06 | F02 must provide internal ops `environment.set_status(suspended, reason=inactivity)`, `environment.schedule_deletion`, `organization.schedule_deletion(reason, grace_days)`, `organization.cancel_deletion`, and per-environment `last_admin_activity_at` / `last_order_at` for the inactivity scanner. | F02 to confirm. |
| OQ-F03-07 | Org-level events (subscription.*, billing.*) — deliverable through org-level webhook endpoints (F04 `webhook_endpoint` is E-scoped)? | F04 to add org-scoped endpoints or deliver to all production envs' endpoints subscribed to `billing.*`. |
| OQ-F03-08 | Marketplace app billing (merchant pays app vendors through platform invoice). | Out of scope v1; future `app_charge` lines on billing invoices. |
| OQ-F03-09 | Should orders meter count cancelled-unpaid orders? | Count, except correction when cancelled within 1 h with failed/no payment (anti-abuse vs fairness). |
| OQ-F03-10 | GBP and other billing currencies. | v1 EUR/USD only. |
| OQ-F03-11 | Exact platform seller entity & country (drives domestic VAT and invoice legal text). | Configurable platform setting; assume one EU entity in v1. |
| OQ-F03-12 | ~~Should Free plan allow live payments with a GMV cap?~~ | Obsolete: there is no Free plan (90 §C13). |
| OQ-F03-13 | Dashboard-originated API calls are unmetered — should MCP calls initiated from the in-dashboard AI assistant also be unmetered? | Metered as `mcp_calls` (they consume compute), but included quotas sized accordingly. |
