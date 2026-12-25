# F14 — Customers, Accounts, Wishlists & Reviews

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-07, R-07, R-15, C-20, R-22, C-26** (customer types §5.23–5.24). Where they conflict with this doc, 03 wins.

> **Amended 2026-12-04 by `../06-auth-and-tenancy.md`:** storefront authentication runs on Better Auth with one shopper pool per environment. A session is one server-side row with one opaque bearer token. JWT access tokens, refresh tokens, refresh rotation, `customer.token_refresh` and JWKS are removed, and the login identity moves to a new table `customer_login`. The affected text below is already rewritten and marked _(amended)_; 06 §8.2 lists it. Where this doc and 06 conflict, 06 wins.

> **Status:** Draft v0.1 · **Owner module:** F14 · **Layer:** 3 Commerce · **Normative references:** `01-conventions.md`, `02-entity-registry.md`
> Tables owned (registry): `customer`, `customer_address`, `customer_credential`, `customer_identity`, `customer_session`, `customer_token`, `customer_group`, `customer_group_member`, `customer_event`, `customer_note`, `gdpr_request`, `wishlist`, `wishlist_item`, `product_review`, `review_media`, `review_reply`, `review_vote`, `product_rating_summary`.
> Tables added by this spec (NEW — not in registry): `customer_account_settings`, `review_settings`, `review_report`; `customer_type`, `customer_type_attribute` (03 C-20); `customer_login` (06 §6.2).

---

## 1. Summary

### 1.1 Purpose

F14 owns the **shopper** side of identity and relationship data for one environment:

1. **Customer profiles** — registered accounts and guest profiles, address book, B2B fields, tags, notes, timeline, cached commercial statistics (orders count, spend per currency, AOV, LTV, RFM).
2. **Storefront authentication** — email + password, magic link, email/SMS OTP, social login (Google, Apple, Facebook, generic OIDC), passkeys (WebAuthn); server-side sessions with one bearer session token (06 §6); account confirmation, password reset, email change, account deletion; staff impersonation.
3. **Customer groups** — static and rule-based groups that drive F12 price lists and tax exemptions and F13 promotion/voucher eligibility.
4. **Identity hygiene** — guest-profile creation from checkouts, later claim on registration, duplicate detection and merge.
5. **Privacy (GDPR/CCPA)** — data export bundle, erasure by anonymization while retaining financial records, deletion grace periods. Consent records themselves live in F19 (`messaging_consent`).
6. **Wishlists** — multiple named lists, anonymous lists merged on login, share links, price-at-add for price-drop alerts.
7. **Product reviews** — submission with verified-purchase detection, moderation queue with auto-publish rules and profanity/spam filtering, merchant replies, helpful votes, abuse reports, rating summary cache and histogram, schema.org `AggregateRating` data for F07/F21, review-request trigger for F19, incentive hooks for F20.

### 1.2 In scope

- Everything listed above, Admin API + Storefront API + MCP tools, dashboard screens (Customers list/detail, Groups, Reviews moderation, Account & Review settings).

### 1.3 Out of scope (v1)

| Item                                                                                      | Decision / where it lives                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platform (dashboard) users                                                                | F01 `user_account` — never mixed with shoppers                                                                                                                                                                                              |
| Marketing consent, preference center, subscriptions                                       | F19 `messaging_consent`, `subscription_topic` (F14 shows them read-only on customer detail and writes them only via F19 operations)                                                                                                         |
| Behavioural segments                                                                      | F19 `segment` (F14 list can _filter by_ segment membership)                                                                                                                                                                                 |
| Loyalty balance, store credit, gift cards                                                 | F20 / F13 (shown on customer detail via their APIs)                                                                                                                                                                                         |
| Saved payment methods                                                                     | F16 `customer_payment_method`                                                                                                                                                                                                               |
| B2B company accounts with multiple buyers, buyer roles, approval flows, quotes, net terms | Out of scope v1 (90-gaps). v1 B2B = single-person customer with `company_name`, `vat_id`, group membership and price lists                                                                                                                  |
| **Product Q&A**                                                                           | **Out of scope v1.** Rationale: needs its own moderation workflow, notifications and storefront UX; low dependency for other modules. Merchants can use F21 pages/FAQ or an app. Listed in §17 for v2                                       |
| Review syndication / import from third-party review platforms                             | Via F23 import (`product_review` import entity) and F24 connectors; no live syndication in v1                                                                                                                                               |
| Product groups sharing reviews (e.g. colour-split products)                               | v2 (§17)                                                                                                                                                                                                                                    |
| Customer-facing multi-factor authentication                                               | v2 (passkeys cover phishing-resistant login in v1)                                                                                                                                                                                          |
| Customer custom attributes schema                                                         | **Customer types** (F14 §5.23) with typed attributes from F06 (`attribute_type = customer_type`, values in F06 `customer_attribute_value`) for merchant-curated fields; F19 `customer_attribute_definition` for automation traits (03 C-20) |

---

## 2. Dependencies

### 2.1 Requires

| Module | What F14 uses                                                                                                                                                                                                                                             |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F02    | `environment`, RBAC, `audit_log_entry`, `user_account` (impersonator)                                                                                                                                                                                     |
| F04    | Event outbox (`domain_event`), webhooks, API keys (publishable keys for storefront), sync extension registry, idempotency, rate-limiter infrastructure                                                                                                    |
| F05    | `channel` (signup channel, default country for phone parsing, storefront URLs), `country`, `country_subdivision`, `currency`, `exchange_rate` (LTV conversion), `store_settings` (timezone); F22 `analytics_settings.reporting_currency` (LTV conversion) |
| F07    | `product`, `product_variant`, `variant_channel_listing` (wishlist prices, review targets)                                                                                                                                                                 |
| F09    | `asset`, `upload_session` (review media, GDPR export files)                                                                                                                                                                                               |
| F18    | `sales_order`, `order_line` (verified purchase, stats, order history); internal op `order.reassign_customer` (merge, guest claim)                                                                                                                         |
| F19    | `messaging_consent` (read/write via F19 ops), `segment_membership` (list filter), `visitor` (anonymous wishlists), transactional notification delivery of account emails/SMS (F19 consumes F14 events)                                                    |

### 2.2 Consumed by

| Module  | What it uses from F14                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F12     | `customer_group` (price list assignment, tax exemptions), `customer.vat_id` (reverse charge)                                                               |
| F13     | `customer_group` ids for promotion/voucher eligibility; `customer.orders_count` for "first order" conditions; store credit accounts keyed by `customer.id` |
| F15     | Customer resolution on checkout (`customer.resolve_for_checkout`), addresses, groups for pricing context, guest-profile creation on completion             |
| F16     | `customer.id` for saved payment methods                                                                                                                    |
| F18     | `customer.id` on orders; customer stats are recomputed from F18 events                                                                                     |
| F19     | Profile, events, groups as segment conditions; `review.request_due` trigger; account notification events                                                   |
| F20     | `customer.id` for loyalty membership; `review.published` for earn rules                                                                                    |
| F11     | Wishlist events and items as recommendation signals                                                                                                        |
| F07/F21 | `product_rating_summary` for product cards and schema.org `AggregateRating`                                                                                |
| F22     | Customer analytics (new vs returning, cohorts), review stats                                                                                               |
| F23     | Import/export of customers, addresses, groups, reviews                                                                                                     |

### 2.3 Internal service contracts F14 exposes (used in-process by other modules)

| Contract                                                                                                          | Input                               | Output                                                                                                                                               | Used by                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer.resolve_pricing_context(customer_id)`                                                                   | customer id                         | `{ customer_id, group_ids[], is_tax_exempt (via F12), vat_id, country }`                                                                             | F12, F13, F15                                                                                                                                         |
| `customer.resolve_for_order(email, customer_id?, channel_id, addresses)`                                          |                                     | `customer_id` (existing or newly created guest profile); null when `create_guest_profiles` is off and no customer has the email                      | F15 completion, F18 draft orders. _(F14.6: `resolveForOrder` in apps/api `customers/guest-profiles.ts`, run in the caller's environment transaction)_ |
| `customer.record_order_stats(order_id)`                                                                           |                                     | — (async, via events)                                                                                                                                | F18 events                                                                                                                                            |
| `gdpr.register_section(module, exporter, eraser)`                                                                 | callback pair                       | —                                                                                                                                                    | every module holding personal data                                                                                                                    |
| `review.verify_purchase(customer_id                                                                               | email, product_id, order_line_id?)` |                                                                                                                                                      | `{ verified: bool, order_line_id? }`                                                                                                                  | F14 internal, F20 |

---

## 3. Concepts & glossary

| Term                  | Definition                                                                                                                                                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Customer**          | A shopper record in one environment (`cus_…`). Either a **registered account** (has ≥ 1 credential or identity, `is_guest_profile = false`) or a **guest profile** (`is_guest_profile = true`, no credentials; created from guest orders). Customers are environment-wide (not channel-scoped). |
| **Guest profile**     | A customer row created automatically for an email that placed an order without signing in. Lets merchants see order history per email, target marketing (consent permitting) and lets the shopper **claim** it later by registering with the same email.                                        |
| **Claim**             | Converting a guest profile into a registered account after the shopper proves ownership of the email (confirmation link / OTP / magic link / verified social email).                                                                                                                            |
| **Merge**             | Staff operation folding a _source_ customer into a _target_ customer; all related data moves to the target; the source becomes `status = merged`.                                                                                                                                               |
| **Credential**        | Something a customer authenticates with that F14 verifies: a password (the `credential` row in `customer_identity`) or a passkey (`customer_credential`).                                                                                                                                       |
| **Identity**          | A federated login (`customer_identity`): Google, Apple, Facebook, generic OIDC.                                                                                                                                                                                                                 |
| **Login**             | The sign-in identity of a registered account (`customer_login`), linked 1:1 to `customer`. Guest profiles have none (06 §6.3).                                                                                                                                                                  |
| **Session**           | One device/browser sign-in (`customer_session`), held server-side. The storefront keeps one opaque session token, called the _customer access token_ across the feature docs, and sends it with each request (06 §6). There are no JWTs and no refresh tokens.                                  |
| **Impersonation**     | Staff user with `customers:impersonate` obtains a short-lived storefront session token for a customer; audited; storefront shows a banner.                                                                                                                                                      |
| **Customer group**    | Commercial classification (`cgr_…`): **static** (manually managed members) or **rule-based** (members computed from a predicate). Deterministic and synchronously available at checkout — unlike F19 marketing segments.                                                                        |
| **Stats cache**       | Denormalized per-customer commercial numbers recomputed from orders (`orders_count`, spend per currency, AOV, LTV in reporting currency, first/last order, RFM scores).                                                                                                                         |
| **RFM**               | Recency/Frequency/Monetary quintile scores (1–5) and a named RFM segment computed nightly.                                                                                                                                                                                                      |
| **Wishlist**          | Named list of products/variants owned by a customer or an anonymous token; may be shared via link.                                                                                                                                                                                              |
| **Price at add**      | The variant's channel price when the item was added; used to detect price drops.                                                                                                                                                                                                                |
| **Review**            | A rating 1–5 with optional title/body/media for one product by one author.                                                                                                                                                                                                                      |
| **Verified purchase** | Review linked to an `order_line` of the author for that product, satisfying review settings (e.g. fulfilled).                                                                                                                                                                                   |
| **Moderation**        | Transition of a review from `pending` to `published` or `rejected` — manual or automatic.                                                                                                                                                                                                       |
| **Rating summary**    | Cached per-product aggregate: count, average, Bayesian average, histogram.                                                                                                                                                                                                                      |
| **Review request**    | A scheduled trigger (`review.request_due`) after delivery that F19 turns into an email/SMS asking for reviews; carries a signed review token.                                                                                                                                                   |
| **GDPR request**      | Export or erasure job for one data subject (`gdr_…`).                                                                                                                                                                                                                                           |

---

## 4. User stories

### 4.1 Merchant admin

- US-F14-01 As an admin I configure which login methods shoppers can use (password, magic link, OTP, Google, Apple, Facebook, passkeys) and the token lifetimes.
- US-F14-02 As an admin I require email confirmation before login, and decide whether guest orders are merged into the account on confirmation.
- US-F14-03 As an admin I create a "Wholesale" group with a rule `has_vat_id = true AND tags contains "wholesale"` and assign a price list to it (in F12).
- US-F14-04 As an admin I configure review moderation: auto-publish verified reviews rated ≥ 4 without profanity; everything else goes to the queue.
- US-F14-05 As an admin I process GDPR export/erasure requests with a full audit trail and legally required retention of invoices.

### 4.2 Support agent

- US-F14-10 I search a customer by email, phone, name, order number or company and see their profile, addresses, orders, checkouts, loyalty, store credit, gift cards, reviews, consents and timeline on one page.
- US-F14-11 I impersonate a customer (with a reason) to reproduce a storefront problem; the session expires automatically and is logged.
- US-F14-12 I see "possible duplicates" for a customer and merge them, choosing which profile survives.
- US-F14-13 I add internal notes, pin one, and tag customers.
- US-F14-14 I disable an abusive account; all sessions end immediately.
- US-F14-15 I send a password-reset email on behalf of the customer.

### 4.3 Marketer

- US-F14-20 I filter customers by group, segment, orders count, total spent, last order date, consent and country, save the view and export it.
- US-F14-21 I use RFM segments ("at risk", "champions") as conditions in groups and F19 segments.
- US-F14-22 I rely on `wishlist.item_price_dropped` and `review.request_due` events to drive F19 journeys.

### 4.4 Catalog / content manager

- US-F14-30 I moderate reviews in a queue with keyboard shortcuts, bulk approve/reject, reply publicly, feature a review.
- US-F14-31 I see rating summaries and histograms per product.

### 4.5 Developer

- US-F14-40 _(amended, 06 §6)_ I build a storefront login with a bearer session token that my server checks with `customer.token_verify`, and I handle social callbacks. (Verifying a signed token locally against JWKS is open item 06 AT-04.)
- US-F14-41 I receive `customer.*`, `wishlist.*` and `review.*` webhooks.
- US-F14-42 I import 200 000 customers with hashed passwords from a previous platform (bcrypt/argon2/PBKDF2 supported; rehash on next login).

### 4.6 Shopper

- US-F14-50 I register, confirm my email, sign in with password/magic link/OTP/Google/Apple/passkey.
- US-F14-51 I manage my profile and address book, see my orders and returns, download invoices, see my loyalty balance.
- US-F14-52 I keep multiple wishlists, share one with a friend, and my anonymous wishlist is kept when I sign in.
- US-F14-53 I write a review (with photos) for a product I bought and get a "Verified purchase" badge; I vote reviews helpful and report abusive ones.
- US-F14-54 I download all my data or delete my account.

### 4.7 AI agent via MCP

- US-F14-60 An agent answers "find customers who spent > 5 000 PLN but have not ordered in 120 days and add them to group Win-back" using `customer_list` + `customer_group_add_members`.
- US-F14-61 An agent triages the review queue: summarizes pending reviews, proposes approve/reject with reason; staff confirms (`review_bulk_moderate` is `destructiveHint=false` but requires `reviews:moderate`).

---

## 5. Data model

All tables are environment-scoped (`environment_id NOT NULL`, first column of every index, 01 §1 T-1). "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by, updated_by, version, metadata, private_metadata` (01 §4). Columns listed explicitly below are in addition to standard columns unless noted.

### 5.1 `customer` (`cus`)

Purpose: one shopper record. Soft-deleted (`deleted_at`) and later anonymized (`erased_at`). Never hard-deleted while orders reference it.

| Column                        | Type          | Null | Default             | Constraints / FK                                                                                                                    | Description                                                                                                                 |
| ----------------------------- | ------------- | ---- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| ＋ standard columns           |               |      |                     |                                                                                                                                     |                                                                                                                             |
| `email`                       | citext        | N    |                     | ≤ 254 chars; RFC 5321 syntax; IDNA-normalized domain; unique per env among live rows (see indexes)                                  | Login/contact email. Erased rows hold `erased+<id8>@invalid.invalid`                                                        |
| `is_email_confirmed`          | boolean       | N    | false               |                                                                                                                                     | Ownership proven (link, OTP, magic link, verified social email)                                                             |
| `email_confirmed_at`          | timestamptz   | Y    |                     |                                                                                                                                     |                                                                                                                             |
| `first_name`                  | text          | Y    |                     | ≤ 256                                                                                                                               |                                                                                                                             |
| `last_name`                   | text          | Y    |                     | ≤ 256                                                                                                                               |                                                                                                                             |
| `phone`                       | text          | Y    |                     | E.164 (`^\+[1-9]\d{6,14}$`)                                                                                                         | Normalized with libphonenumber using `signup_channel.default_country` as default region                                     |
| `is_phone_confirmed`          | boolean       | N    | false               |                                                                                                                                     | Proven via SMS OTP                                                                                                          |
| `locale`                      | text          | Y    |                     | BCP-47; must be in `environment_locale`                                                                                             | Preferred language for messages                                                                                             |
| `birth_date`                  | date          | Y    |                     | 1900-01-01 ≤ x ≤ today − 13 years                                                                                                   | Only stored when `customer_account_settings.collect_birth_date`                                                             |
| `gender`                      | text          | Y    |                     | enum(female\|male\|non_binary\|other\|prefer_not_to_say)                                                                            | Optional; only when `collect_gender`                                                                                        |
| `status`                      | text          | N    | 'active'            | enum(active\|disabled\|deleted\|merged\|erased)                                                                                     | See §7.1                                                                                                                    |
| `disabled_reason`             | text          | Y    |                     | ≤ 500                                                                                                                               | Required when status = disabled                                                                                             |
| `is_guest_profile`            | boolean       | N    | false               |                                                                                                                                     | true = created from guest order, no credentials/identities                                                                  |
| `source`                      | text          | N    | 'storefront_signup' | enum(storefront_signup\|checkout_guest\|admin\|import\|api\|social\|app\|merge)                                                     | How the row was created                                                                                                     |
| `signup_channel_id`           | uuid          | Y    |                     | FK → `channel.id` ON DELETE SET NULL                                                                                                | Channel of registration / first order                                                                                       |
| `customer_type_id`            | uuid          | Y    |                     | FK → `customer_type.id` ON DELETE RESTRICT                                                                                          | Customer type (03 C-20). NULL → no typed attributes. New customers get `customer_account_settings.default_customer_type_id` |
| `default_billing_address_id`  | uuid          | Y    |                     | FK → `customer_address.id` ON DELETE SET NULL; must belong to this customer                                                         |                                                                                                                             |
| `default_shipping_address_id` | uuid          | Y    |                     | FK → `customer_address.id` ON DELETE SET NULL; must belong to this customer                                                         |                                                                                                                             |
| `company_name`                | text          | Y    |                     | ≤ 256                                                                                                                               | B2B                                                                                                                         |
| `vat_id`                      | text          | Y    |                     | ≤ 32; uppercase, no spaces; format check per country prefix                                                                         | B2B VAT ID                                                                                                                  |
| `vat_id_status`               | text          | N    | 'unvalidated'       | enum(unvalidated\|valid\|invalid\|unavailable)                                                                                      | Result of VIES/registry validation (F12/F24 connector)                                                                      |
| `vat_id_validated_at`         | timestamptz   | Y    |                     |                                                                                                                                     |                                                                                                                             |
| `note`                        | text          | Y    |                     | ≤ 2 000                                                                                                                             | Pinned summary note (staff-only, never exposed to storefront)                                                               |
| `tags`                        | text[]        | N    | '{}'                | ≤ 50 tags; each `[a-z0-9][a-z0-9 _:-]{0,63}` lowercased                                                                             | Free-form staff tags                                                                                                        |
| `external_reference`          | text          | Y    |                     | ≤ 255; unique per env when not null                                                                                                 | ERP/CRM id                                                                                                                  |
| `last_login_at`               | timestamptz   | Y    |                     |                                                                                                                                     | Last successful authentication (any method)                                                                                 |
| `login_locked_until`          | timestamptz   | Y    |                     |                                                                                                                                     | Lockout after repeated failures (§8.6)                                                                                      |
| `failed_login_count`          | integer       | N    | 0                   | ≥ 0                                                                                                                                 | Reset on success                                                                                                            |
| `orders_count`                | integer       | N    | 0                   | ≥ 0                                                                                                                                 | Placed orders excluding draft/cancelled/expired (§8.3)                                                                      |
| `spend_stats`                 | jsonb         | N    | '{}'                | schema §5.1.1                                                                                                                       | Per-currency spend                                                                                                          |
| `ltv_amount`                  | numeric(19,4) | N    | 0                   | ≥ 0                                                                                                                                 | Net spend converted to `ltv_currency`                                                                                       |
| `ltv_currency`                | char(3)       | Y    |                     | FK → `currency.code`                                                                                                                | Reporting currency at computation time (F22 `analytics_settings.reporting_currency`, overridable)                           |
| `aov_amount`                  | numeric(19,4) | N    | 0                   |                                                                                                                                     | `ltv_amount / orders_count` (0 when no orders)                                                                              |
| `first_order_at`              | timestamptz   | Y    |                     |                                                                                                                                     |                                                                                                                             |
| `last_order_at`               | timestamptz   | Y    |                     |                                                                                                                                     |                                                                                                                             |
| `last_order_id`               | uuid          | Y    |                     | FK → `sales_order.id` ON DELETE SET NULL                                                                                            |                                                                                                                             |
| `returns_count`               | integer       | N    | 0                   |                                                                                                                                     | Completed returns                                                                                                           |
| `refunded_amount`             | numeric(19,4) | N    | 0                   |                                                                                                                                     | In `ltv_currency`                                                                                                           |
| `rfm_recency`                 | smallint      | Y    |                     | 1–5                                                                                                                                 |                                                                                                                             |
| `rfm_frequency`               | smallint      | Y    |                     | 1–5                                                                                                                                 |                                                                                                                             |
| `rfm_monetary`                | smallint      | Y    |                     | 1–5                                                                                                                                 |                                                                                                                             |
| `rfm_segment`                 | text          | Y    |                     | enum(champions\|loyal\|potential_loyalist\|new\|promising\|need_attention\|about_to_sleep\|at_risk\|cannot_lose\|hibernating\|lost) | §8.4                                                                                                                        |
| `stats_refreshed_at`          | timestamptz   | Y    |                     |                                                                                                                                     |                                                                                                                             |
| `merged_into_customer_id`     | uuid          | Y    |                     | FK → `customer.id`; set iff status = merged                                                                                         |                                                                                                                             |
| `deleted_at`                  | timestamptz   | Y    |                     |                                                                                                                                     | Soft delete (status deleted/erased/merged)                                                                                  |
| `erased_at`                   | timestamptz   | Y    |                     |                                                                                                                                     | PII anonymized                                                                                                              |

#### 5.1.1 `spend_stats` JSON schema

```json
{
  "PLN": {
    "orders_count": 7,
    "total_spent": "4312.50",
    "refunded": "120.00",
    "net_spent": "4192.50",
    "aov": "598.93",
    "last_order_at": "2026-11-20T10:01:00Z"
  },
  "EUR": {
    "orders_count": 1,
    "total_spent": "89.00",
    "refunded": "0.00",
    "net_spent": "89.00",
    "aov": "89.00",
    "last_order_at": "2025-06-01T08:00:00Z"
  }
}
```

Amounts are strings (01 §5). Keys are ISO currency codes of the orders' channels.

**Indexes**

- `ux_customer_email` UNIQUE `(environment_id, email)` WHERE `status IN ('active','disabled')` — guest profiles included (one profile per email).
- `ux_customer_external_ref` UNIQUE `(environment_id, external_reference)` WHERE `external_reference IS NOT NULL`.
- `ix_customer_phone` `(environment_id, phone)` WHERE phone IS NOT NULL.
- `ix_customer_name_trgm` GIN trigram on `(first_name || ' ' || last_name || ' ' || coalesce(company_name,''))`.
- `ix_customer_email_trgm` GIN trigram on `email` (partial search).
- `ix_customer_tags` GIN `(tags)`.
- `ix_customer_stats` `(environment_id, ltv_amount DESC)`, `(environment_id, orders_count)`, `(environment_id, last_order_at)`, `(environment_id, created_at)`.
- `ix_customer_rfm` `(environment_id, rfm_segment)`.
- `ix_customer_status` `(environment_id, status, is_guest_profile)`.

### 5.2 `customer_address` (`adr`)

Purpose: address book entries. Address VO per 01 §5.1. Hard-deleted (orders hold snapshots).

| Column              | Type        | Null | Default       | Constraints / FK                                     | Description                               |
| ------------------- | ----------- | ---- | ------------- | ---------------------------------------------------- | ----------------------------------------- |
| ＋ standard columns |             |      |               |                                                      |                                           |
| `customer_id`       | uuid        | N    |               | FK → `customer.id` ON DELETE CASCADE                 | Owner                                     |
| `label`             | text        | Y    |               | ≤ 64                                                 | e.g. "Home", "Office"                     |
| `first_name`        | text        | Y    |               | ≤ 256                                                | VO                                        |
| `last_name`         | text        | Y    |               | ≤ 256                                                | VO                                        |
| `company_name`      | text        | Y    |               | ≤ 256                                                | VO                                        |
| `street_address_1`  | text        | N    |               | ≤ 256                                                | VO                                        |
| `street_address_2`  | text        | Y    |               | ≤ 256                                                | VO                                        |
| `city`              | text        | N    |               | ≤ 256                                                | VO                                        |
| `city_area`         | text        | Y    |               | ≤ 128                                                | VO                                        |
| `postal_code`       | text        | Y    |               | ≤ 20; per-country format                             | VO                                        |
| `country`           | char(2)     | N    |               | FK → `country.code`                                  | VO                                        |
| `country_area`      | text        | Y    |               | ≤ 128; ISO 3166-2 when the country uses subdivisions | VO                                        |
| `phone`             | text        | Y    |               | E.164                                                | VO                                        |
| `vat_id`            | text        | Y    |               | ≤ 32                                                 | VO                                        |
| `validation_status` | text        | N    | 'unvalidated' | enum(unvalidated\|valid\|invalid\|overridden)        | VO                                        |
| `address_hash`      | text        | N    |               | sha256 hex of normalized (§8.2)                      | Dedupe on create/merge                    |
| `last_used_at`      | timestamptz | Y    |               |                                                      | Updated when used in a completed checkout |

**Indexes**: `ix_customer_address_customer (environment_id, customer_id)`; `ux_customer_address_hash UNIQUE (environment_id, customer_id, address_hash)`.

**Notes**: max 100 addresses per customer (`ADDRESS_LIMIT_REACHED`). Deleting a default address clears the default pointer.

> **Amended 2026-12-04 (06 §6.2).** §5.3–5.6 are Better Auth's tables under our names. Each has Better Auth's columns for its model, the F14 columns below that still apply, and `environment_id` behind RLS. They reference `customer_login`. _(F14.3)_ The exact column lists are written back below: `customer_identity` references `customer_login` only; `customer_session` keeps `customer_id` next to `customer_login_id` (the validator and the session list read it without a join); `customer_token` keeps `customer_id` (a token may exist before a login, e.g. `set_password` for a guest profile).
>
> | Table                         | Now holds                                                                                                                                                                                                                                                                             |
> | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | `customer_login` (**new**, E) | Login identity: `id`, `environment_id`, `customer_id` (unique FK → `customer.id`), `email` (citext, `UNIQUE (environment_id, email)`), `is_email_confirmed`, timestamps. One row per registered account; none for a guest profile. `email` always equals `customer.email` (06 AU-26). |
> | `customer_credential` (§5.3)  | Passkeys only. `password_hash`, `password_algo`, `password_changed_at` and `must_change_password` move to the `credential` row of `customer_identity`.                                                                                                                                |
> | `customer_identity` (§5.4)    | Social and OIDC identities, plus one `credential` row for each account that has a password.                                                                                                                                                                                           |
> | `customer_session` (§5.5)     | One session token per row; refresh columns removed.                                                                                                                                                                                                                                   |
> | `customer_token` (§5.6)       | One-time tokens and codes, stored hashed.                                                                                                                                                                                                                                             |

### 5.3 `customer_credential`

Purpose: passkeys. Never returned via any API except passkey metadata (name, created, last used).

_(F14.3, 06 §6.2)_ Passwords do not live here: the hash and `password_algo`, `password_changed_at`, `must_change_password` are columns of the `credential` row of `customer_identity` (§5.4), which is Better Auth's account model. The `kind = password` columns below are superseded; the table arrives with F14.4 for passkeys only.

`customer_login` (06 §6.2, built by F14.3): `id`, `environment_id`, `customer_id` (FK → `customer.id` ON DELETE CASCADE, unique per environment), `email` (citext, unique per environment, always equal to `customer.email`, 06 AU-26), `is_email_confirmed`, `name` (Better Auth's required user field, kept empty), standard columns. One row per registered account; a guest profile has none until it registers.

| Column                     | Type        | Null | Default | Constraints / FK                                                           | Description                                                              |
| -------------------------- | ----------- | ---- | ------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `id`                       | uuid        | N    | uuidv7  | PK                                                                         |                                                                          |
| `environment_id`           | uuid        | N    |         | FK → environment                                                           |                                                                          |
| `customer_id`              | uuid        | N    |         | FK → `customer.id` ON DELETE CASCADE                                       |                                                                          |
| `kind`                     | text        | N    |         | enum(password\|passkey)                                                    |                                                                          |
| `password_hash`            | text        | Y    |         | required iff kind = password                                               | PHC string                                                               |
| `password_algo`            | text        | Y    |         | enum(argon2id\|bcrypt\|pbkdf2_sha256\|pbkdf2_sha512\|scrypt\|sha512_crypt) | Imported legacy algos accepted; rehashed to argon2id on successful login |
| `password_changed_at`      | timestamptz | Y    |         |                                                                            |                                                                          |
| `must_change_password`     | boolean     | N    | false   |                                                                            | Forces change on next login (e.g. after import of weak algo or breach)   |
| `webauthn_credential_id`   | bytea       | Y    |         | required iff kind = passkey; unique per env                                |                                                                          |
| `webauthn_public_key`      | bytea       | Y    |         | COSE key                                                                   |                                                                          |
| `webauthn_sign_count`      | bigint      | Y    |         | ≥ 0                                                                        | Clone detection                                                          |
| `webauthn_transports`      | text[]      | Y    |         | subset of usb, nfc, ble, internal, hybrid                                  |                                                                          |
| `webauthn_aaguid`          | uuid        | Y    |         |                                                                            | Authenticator model                                                      |
| `webauthn_rp_id`           | text        | Y    |         | must be in `customer_account_settings.webauthn_rp_ids`                     | Relying-party domain                                                     |
| `webauthn_backup_eligible` | boolean     | Y    |         |                                                                            |                                                                          |
| `webauthn_backup_state`    | boolean     | Y    |         |                                                                            | Synced passkey                                                           |
| `name`                     | text        | Y    |         | ≤ 64                                                                       | User-visible passkey name ("iPhone")                                     |
| `last_used_at`             | timestamptz | Y    |         |                                                                            |                                                                          |
| `created_at`               | timestamptz | N    | now()   |                                                                            |                                                                          |
| `updated_at`               | timestamptz | N    | now()   |                                                                            |                                                                          |

**Indexes**: `ux_credential_password UNIQUE (environment_id, customer_id) WHERE kind='password'`; `ux_credential_webauthn UNIQUE (environment_id, webauthn_credential_id) WHERE kind='passkey'`; max 10 passkeys per customer.

### 5.4 `customer_identity`

Purpose: social / OIDC logins linked to a customer.

| Column                   | Type        | Null | Default | Constraints / FK                                                                                  | Description                                                                            |
| ------------------------ | ----------- | ---- | ------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `id`                     | uuid        | N    | uuidv7  | PK                                                                                                |                                                                                        |
| `environment_id`         | uuid        | N    |         |                                                                                                   |                                                                                        |
| `customer_login_id`      | uuid        | N    |         | FK → `customer_login.id` ON DELETE CASCADE                                                        | _(F14.3, 06 §6.2: was `customer_id`)_                                                  |
| `provider`               | text        | N    |         | enum(credential\|google\|apple\|facebook\|oidc)                                                   | `credential`: the password row (one per login)                                         |
| `provider_key`           | text        | Y    |         | ≤ 64; = provider for built-ins; slug of configured OIDC provider for `oidc`; null on `credential` |                                                                                        |
| `provider_subject`       | text        | N    |         | ≤ 255                                                                                             | `sub` claim / Facebook user id; the login id on `credential`                           |
| `password_hash`          | text        | Y    |         | only on `credential`                                                                              | PHC string, argon2id m=19456,t=2,p=1 (BR-F14-16)                                       |
| `password_algo`          | text        | Y    |         | enum(argon2id\|bcrypt\|pbkdf2_sha256\|pbkdf2_sha512\|scrypt\|sha512_crypt)                        | Imported legacy algorithms; rehashed to argon2id on a successful sign-in               |
| `password_changed_at`    | timestamptz | Y    |         |                                                                                                   |                                                                                        |
| `must_change_password`   | boolean     | N    | false   |                                                                                                   | The next password sign-in answers `PASSWORD_CHANGE_REQUIRED` with a set-password token |
| `email`                  | citext      | Y    |         |                                                                                                   | Email reported by provider                                                             |
| `email_verified`         | boolean     | N    | false   |                                                                                                   | As asserted by the provider                                                            |
| `profile`                | jsonb       | N    | '{}'    | ≤ 8 KB; allow-listed claims only (name, given_name, family_name, picture, locale)                 |                                                                                        |
| `is_private_relay_email` | boolean     | N    | false   |                                                                                                   | Apple "Hide my email" (`@privaterelay.appleid.com`)                                    |
| `last_login_at`          | timestamptz | Y    |         |                                                                                                   |                                                                                        |
| `created_at`             | timestamptz | N    | now()   |                                                                                                   |                                                                                        |
| `updated_at`             | timestamptz | N    | now()   |                                                                                                   |                                                                                        |

**Indexes**: `ux_customer_identity_subject UNIQUE (environment_id, provider_key, provider_subject) WHERE provider_key IS NOT NULL`; `ux_customer_identity_login_provider UNIQUE (environment_id, customer_login_id, provider_key)` (one identity per provider per login); `ux_customer_identity_credential UNIQUE (environment_id, customer_login_id) WHERE provider = 'credential'`.

### 5.5 `customer_session`

Purpose: sessions (one per device sign-in) and impersonation sessions.

| Column                  | Type        | Null | Default    | Constraints / FK                                                                                                                                           | Description                                                                                                                                                                                          |
| ----------------------- | ----------- | ---- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | uuid        | N    | uuidv7     | PK                                                                                                                                                         | Session id shown in the shopper's session list                                                                                                                                                       |
| `environment_id`        | uuid        | N    |            |                                                                                                                                                            |                                                                                                                                                                                                      |
| `customer_login_id`     | uuid        | N    |            | FK → `customer_login.id` ON DELETE CASCADE                                                                                                                 | Better Auth's `userId` (F14.3)                                                                                                                                                                       |
| `customer_id`           | uuid        | N    |            | FK → `customer.id` ON DELETE CASCADE                                                                                                                       |                                                                                                                                                                                                      |
| `kind`                  | text        | N    | 'standard' | enum(standard\|impersonation)                                                                                                                              |                                                                                                                                                                                                      |
| `auth_method`           | text        | N    |            | enum(password\|magic_link\|email_otp\|sms_otp\|social\|passkey\|impersonation\|token_exchange)                                                             | Method of initial authentication. `token_exchange`: internal `customer.token_exchange` for the F30 hosted checkout handoff (refresh TTL ≤ 2 h, not exchangeable again; 03 C-26 d)                    |
| `identity_provider_key` | text        | Y    |            |                                                                                                                                                            | For social                                                                                                                                                                                           |
| `token`                 | text        | N    |            | UNIQUE                                                                                                                                                     | Opaque session token (random). How it is stored is open item 06 AT-02                                                                                                                                |
| `remember_me`           | boolean     | N    | true       |                                                                                                                                                            | Controls sliding TTL                                                                                                                                                                                 |
| `channel_id`            | uuid        | Y    |            | FK → `channel.id`                                                                                                                                          | Channel of sign-in (for audit / analytics)                                                                                                                                                           |
| `ip_address`            | text        | Y    |            |                                                                                                                                                            | At creation (text: Better Auth writes it)                                                                                                                                                            |
| `last_ip_address`       | text        | Y    |            |                                                                                                                                                            |                                                                                                                                                                                                      |
| `user_agent`            | text        | Y    |            | ≤ 512                                                                                                                                                      |                                                                                                                                                                                                      |
| `device_label`          | text        | Y    |            | ≤ 128                                                                                                                                                      | Derived ("Chrome on macOS")                                                                                                                                                                          |
| `last_used_at`          | timestamptz | N    | now()      |                                                                                                                                                            | Last time the sliding expiry was extended (§8.7)                                                                                                                                                     |
| `expires_at`            | timestamptz | N    |            |                                                                                                                                                            | Sliding expiry                                                                                                                                                                                       |
| `absolute_expires_at`   | timestamptz | N    |            |                                                                                                                                                            | Hard cap                                                                                                                                                                                             |
| `revoked_at`            | timestamptz | Y    |            |                                                                                                                                                            |                                                                                                                                                                                                      |
| `revoked_reason`        | text        | Y    |            | enum(logout\|logout_all\|password_changed\|password_reset\|email_changed\|disabled\|deleted\|staff_revoked\|merged\|expired\|evicted\|impersonation_ended) | `evicted`: the 51st session pushed it out. A token whose session was revoked with `disabled` answers `ACCOUNT_DISABLED` while the customer stays disabled (AC-F14-05), else `CUSTOMER_TOKEN_INVALID` |
| `impersonator_user_id`  | uuid        | Y    |            | `user_account.id` (a G table, so no FK); required iff kind = impersonation                                                                                 |                                                                                                                                                                                                      |
| `impersonation_reason`  | text        | Y    |            | 10–500 chars; required iff kind = impersonation                                                                                                            |                                                                                                                                                                                                      |
| `created_at`            | timestamptz | N    | now()      |                                                                                                                                                            |                                                                                                                                                                                                      |

Public id of a session: `cses_…` (02). The table also has the standard columns (`updated_at`, `version`, metadata) Better Auth expects of its session model.

**Indexes**: `ix_session_customer (environment_id, customer_id, revoked_at)`; `ux_session_token UNIQUE (token)`; `ix_session_expiry (expires_at)` for cleanup. Max 50 active standard sessions per customer (oldest revoked on overflow).

### 5.6 `customer_token`

Purpose: one-time tokens/codes.

| Column           | Type        | Null | Default | Constraints / FK                                                                                                       | Description                                                                |
| ---------------- | ----------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `id`             | uuid        | N    | uuidv7  | PK                                                                                                                     |                                                                            |
| `environment_id` | uuid        | N    |         |                                                                                                                        |                                                                            |
| `customer_id`    | uuid        | Y    |         | FK → `customer.id` ON DELETE CASCADE                                                                                   | NULL for OTP/magic link to not-yet-existing accounts (passwordless signup) |
| `kind`           | text        | N    |         | enum(email_confirmation\|password_reset\|set_password\|magic_link\|email_otp\|sms_otp\|email_change\|account_deletion) |                                                                            |
| `token_hash`     | bytea       | Y    |         | sha256 of the 32-byte random token; for link-based kinds                                                               |                                                                            |
| `code_hash`      | bytea       | Y    |         | HMAC-SHA256(env_secret, code); for OTP kinds                                                                           | 6-digit code                                                               |
| `target`         | citext      | N    |         | email or E.164 phone                                                                                                   | Where it was sent                                                          |
| `new_email`      | citext      | Y    |         | required iff kind = email_change                                                                                       |                                                                            |
| `redirect_url`   | text        | Y    |         | must match allow-list                                                                                                  | Storefront landing URL                                                     |
| `channel_id`     | uuid        | Y    |         | FK → `channel.id`                                                                                                      | Channel context (templates, branding)                                      |
| `attempts`       | smallint    | N    | 0       | ≤ 5 for OTP                                                                                                            | Failed verification attempts                                               |
| `expires_at`     | timestamptz | N    |         |                                                                                                                        |                                                                            |
| `consumed_at`    | timestamptz | Y    |         |                                                                                                                        | Single use                                                                 |
| `invalidated_at` | timestamptz | Y    |         |                                                                                                                        | Superseded by a newer token of same kind                                   |
| `requested_ip`   | inet        | Y    |         |                                                                                                                        |                                                                            |
| `created_at`     | timestamptz | N    | now()   |                                                                                                                        |                                                                            |

**Indexes**: `ux_token_hash UNIQUE (token_hash)` WHERE not null; `ix_token_target (environment_id, kind, target, created_at DESC)`; `ix_token_expiry (expires_at)`. Rows deleted 30 days after expiry.

**TTL defaults**: email_confirmation 72 h; password_reset 60 min; set_password 7 days; magic_link 15 min; email_otp/sms_otp 10 min; email_change 24 h; account_deletion 24 h.

### 5.7 `customer_group` (`cgr`)

| Column                  | Type        | Null | Default  | Constraints / FK                         | Description                                                         |
| ----------------------- | ----------- | ---- | -------- | ---------------------------------------- | ------------------------------------------------------------------- |
| ＋ standard columns     |             |      |          |                                          |                                                                     |
| `name`                  | text        | N    |          | 1–100; unique per env (case-insensitive) |                                                                     |
| `slug`                  | text        | N    |          | slug rules 01 §3; unique per env         | Stable reference for apps/storefront                                |
| `description`           | text        | Y    |          | ≤ 1 000                                  |                                                                     |
| `kind`                  | text        | N    | 'static' | enum(static\|rule_based)                 | Immutable after creation                                            |
| `rules`                 | jsonb       | Y    |          | required iff rule_based; schema §8.5     | Predicate                                                           |
| `status`                | text        | N    | 'active' | enum(active\|archived)                   | Archived groups keep members but are ignored by pricing/eligibility |
| `color`                 | text        | Y    |          | `^#[0-9a-f]{6}$`                         | Dashboard badge                                                     |
| `auto_assign_on_signup` | boolean     | N    | false    | only for static groups                   | New registered customers join automatically                         |
| `is_storefront_visible` | boolean     | N    | false    |                                          | Whether `customer.me` exposes membership (slug + name)              |
| `member_count`          | integer     | N    | 0        |                                          | Cache                                                               |
| `recompute_status`      | text        | N    | 'idle'   | enum(idle\|queued\|running\|failed)      | rule_based only                                                     |
| `last_recomputed_at`    | timestamptz | Y    |          |                                          |                                                                     |
| `last_recompute_error`  | text        | Y    |          |                                          |                                                                     |
| `rules_version`         | integer     | N    | 1        |                                          | Incremented on rules change (stale membership detection)            |

**Indexes**: `ux_customer_group_slug UNIQUE (environment_id, slug)`; `ux_customer_group_name UNIQUE (environment_id, lower(name))`. Limit: 200 groups per env (plan-dependent).

_(F14.7)_ Two more columns carry the §7.6 retry backoff: `recompute_attempts` (smallint, default 0) and `recompute_due_at` (timestamptz, not before). After the third failed attempt (1, 5, 30 min) the group stays `failed` until staff recompute it or change its rules.

### 5.8 `customer_group_member`

| Column                          | Type        | Null | Default | Constraints / FK                                       | Description                                  |
| ------------------------------- | ----------- | ---- | ------- | ------------------------------------------------------ | -------------------------------------------- |
| `environment_id`                | uuid        | N    |         |                                                        |                                              |
| `customer_group_id`             | uuid        | N    |         | FK → `customer_group.id` ON DELETE CASCADE             | PK part                                      |
| `customer_id`                   | uuid        | N    |         | FK → `customer.id` ON DELETE CASCADE                   | PK part                                      |
| `source`                        | text        | N    |         | enum(manual\|rule\|import\|api\|signup_default\|merge) |                                              |
| `rules_version`                 | integer     | Y    |         |                                                        | For rule members: version that admitted them |
| `valid_until`                   | timestamptz | Y    |         | static only                                            | Time-boxed membership; expiry job removes    |
| `added_at`                      | timestamptz | N    | now()   |                                                        |                                              |
| `added_by_type` / `added_by_id` | actor_ref   | Y    |         |                                                        |                                              |

**PK** `(environment_id, customer_group_id, customer_id)`; index `ix_cgm_customer (environment_id, customer_id)`. Max 50 groups per customer.

### 5.9 `customer_event`

Purpose: customer timeline (business history). Append-only. Partitioned monthly by `occurred_at` (retention: life of customer; erased customers keep events with PII removed from `data`).

| Column                    | Type        | Null | Default | Constraints / FK                         | Description                        |
| ------------------------- | ----------- | ---- | ------- | ---------------------------------------- | ---------------------------------- |
| `id`                      | uuid        | N    | uuidv7  | PK                                       |                                    |
| `environment_id`          | uuid        | N    |         |                                          |                                    |
| `customer_id`             | uuid        | N    |         | FK → `customer.id`                       |                                    |
| `type`                    | text        | N    |         | enum, see §5.9.1                         |                                    |
| `occurred_at`             | timestamptz | N    | now()   |                                          |                                    |
| `actor_type` / `actor_id` | actor_ref   | N    |         |                                          | Who caused it                      |
| `order_id`                | uuid        | Y    |         | FK → `sales_order.id` ON DELETE SET NULL | Related order                      |
| `related_customer_id`     | uuid        | Y    |         | FK → `customer.id`                       | Merge counterpart                  |
| `data`                    | jsonb       | N    | '{}'    | ≤ 8 KB                                   | Type-specific details (no secrets) |
| `ip_address`              | inet        | Y    |         |                                          | For auth events                    |

#### 5.9.1 Event types

`account_created`, `guest_profile_created`, `account_claimed`, `account_confirmed`, `account_disabled`, `account_enabled`, `account_deletion_requested`, `account_deletion_cancelled`, `account_deleted`, `password_set`, `password_changed`, `password_reset_requested`, `password_reset`, `password_reset_sent_by_staff`, `email_change_requested`, `email_changed`, `email_assigned` (staff changed email), `name_assigned`, `phone_changed`, `phone_confirmed`, `signed_in_new_device`, `login_locked`, `sessions_revoked`, `social_linked`, `social_unlinked`, `passkey_added`, `passkey_removed`, `address_added`, `address_updated`, `address_removed`, `default_address_changed`, `note_added`, `note_updated`, `note_deleted`, `tag_added`, `tag_removed`, `group_joined`, `group_left`, `order_placed`, `order_linked`, `review_submitted`, `merged_from`, `merged_into`, `impersonation_started`, `impersonation_ended`, `gdpr_export_requested`, `gdpr_export_completed`, `gdpr_erasure_requested`, `gdpr_erasure_completed`, `vat_id_validated`, `imported`.

Index: `ix_customer_event (environment_id, customer_id, occurred_at DESC)`.

### 5.10 `customer_note`

| Column              | Type        | Null | Default | Constraints / FK                                      | Description         |
| ------------------- | ----------- | ---- | ------- | ----------------------------------------------------- | ------------------- |
| ＋ standard columns |             |      |         |                                                       |                     |
| `customer_id`       | uuid        | N    |         | FK → `customer.id` ON DELETE CASCADE                  |                     |
| `body`              | text        | N    |         | 1–5 000; Markdown subset (bold, italic, links, lists) |                     |
| `is_pinned`         | boolean     | N    | false   | max 3 pinned per customer                             |                     |
| `order_id`          | uuid        | Y    |         | FK → `sales_order.id` ON DELETE SET NULL              | Optional context    |
| `deleted_at`        | timestamptz | Y    |         |                                                       | Soft delete (audit) |

Index: `ix_customer_note (environment_id, customer_id, created_at DESC)`.

### 5.11 `gdpr_request` (`gdr`)

| Column               | Type        | Null | Default   | Constraints / FK                                                                                   | Description                                                                                                                                |
| -------------------- | ----------- | ---- | --------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| ＋ standard columns  |             |      |           |                                                                                                    |                                                                                                                                            |
| `type`               | text        | N    |           | enum(export\|erasure)                                                                              | Account deletion = erasure with `source = customer`                                                                                        |
| `status` | text | N | 'pending' | enum(pending\|scheduled\|processing\|completed\|failed\|cancelled\|rejected) | §7.4 |
| `source`             | text        | N    |           | enum(customer\|staff\|api)                                                                         |                                                                                                                                            |
| `customer_id`        | uuid        | Y    |           | FK → `customer.id`                                                                                 | NULL when subject is an email without a customer row                                                                                       |
| `subject_email` | citext | Y | | | Snapshot at request time; NULL once an erasure of the person completed (the hash stays) |
| `subject_email_hash` | text        | Y    |           | sha256                                                                                             | Kept after erasure for proof                                                                                                               |
| `legal_basis_note`   | text        | Y    |           | ≤ 2 000; required for staff/api source                                                             | e.g. ticket reference                                                                                                                      |
| `scheduled_for`      | timestamptz | Y    |           |                                                                                                    | Erasure grace period end                                                                                                                   |
| `started_at`         | timestamptz | Y    |           |                                                                                                    |                                                                                                                                            |
| `completed_at`       | timestamptz | Y    |           |                                                                                                    |                                                                                                                                            |
| `sections` | jsonb | N | '[]' | | Progress per section, in the order they ran: `[{"section":"orders","module":"F18","status":"completed","attempts":1,"records":12,"retained":3,"retained_reason":"accounting"}]`; `retained_reason` is `accounting` or `consent_proof` |
| `options` | jsonb | N | '{}' | | Erasure: `{ force?, erase_review_content? }` |
| `export_asset_id`    | uuid        | Y    |           | FK → `asset.id`                                                                                    | Private ZIP in F09                                                                                                                         |
| `export_expires_at`  | timestamptz | Y    |           |                                                                                                    | Link validity                                                                                                                              |
| `download_count`     | integer     | N    | 0         |                                                                                                    |                                                                                                                                            |
| `failure_reason` | text | Y | | | `section:<name>`, `file_not_stored`, `file_not_ready` or `not_finished`; never the text of an error, which could carry personal data |
| `rejection_reason`   | text        | Y    |           | ≤ 1 000                                                                                            |                                                                                                                                            |

Indexes: `ix_gdpr_status (environment_id, status, scheduled_for)`; `ix_gdpr_customer (environment_id, customer_id)`; at most one open request (pending, scheduled, processing) per type and customer, and per type and email for requests without a customer.

### 5.12 `wishlist` (`wsl`)

| Column                 | Type        | Null | Default    | Constraints / FK                                              | Description                                                                                            |
| ---------------------- | ----------- | ---- | ---------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| ＋ standard columns    |             |      |            |                                                               |                                                                                                        |
| `customer_id`          | uuid        | Y    |            | FK → `customer.id` ON DELETE CASCADE                          | Owner (registered)                                                                                     |
| `anonymous_token_hash` | bytea       | Y    |            | sha256; exactly one of customer_id / anonymous_token_hash set | Anonymous owner secret                                                                                 |
| `visitor_id`           | uuid        | Y    |            | FK → `visitor.id` (F19) ON DELETE SET NULL                    | Optional link for tracking                                                                             |
| `channel_id`           | uuid        | N    |            | FK → `channel.id`                                             | Pricing/availability context                                                                           |
| `name`                 | text        | N    | 'Wishlist' | 1–100                                                         |                                                                                                        |
| `description`          | text        | Y    |            | ≤ 500                                                         |                                                                                                        |
| `is_default`           | boolean     | N    | false      | exactly one default per customer                              |                                                                                                        |
| `visibility`           | text        | N    | 'private'  | enum(private\|link\|public)                                   | `link` = anyone with share token; `public` = listed on public profile (reserved, v1 behaves like link) |
| `share_token`          | text        | Y    |            | 22 chars base62; unique per env                               | Generated when visibility ≠ private                                                                    |
| `item_count`           | integer     | N    | 0          |                                                               | Cache                                                                                                  |
| `expires_at`           | timestamptz | Y    |            | anonymous only                                                | `now() + anonymous_wishlist_ttl_days`, refreshed on activity                                           |
| `last_activity_at`     | timestamptz | N    | now()      |                                                               |                                                                                                        |

Indexes: `ix_wishlist_customer (environment_id, customer_id)`; `ux_wishlist_default UNIQUE (environment_id, customer_id) WHERE is_default`; `ux_wishlist_share UNIQUE (environment_id, share_token) WHERE share_token IS NOT NULL`; `ux_wishlist_anon UNIQUE (anonymous_token_hash) WHERE not null`. Limits: 20 wishlists/customer (setting), 1 anonymous wishlist per token.

### 5.13 `wishlist_item`

| Column                        | Type          | Null | Default | Constraints / FK                                                                                               | Description                                          |
| ----------------------------- | ------------- | ---- | ------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `id`                          | uuid          | N    | uuidv7  | PK (API id = `wsl_…:<item uuid>` not exposed; items addressed by `(wishlist_id, item_id)` using prefix `wli`*) |                                                      |
| `environment_id`              | uuid          | N    |         |                                                                                                                |                                                      |
| `wishlist_id`                 | uuid          | N    |         | FK → `wishlist.id` ON DELETE CASCADE                                                                           |                                                      |
| `product_id`                  | uuid          | N    |         | FK → `product.id` ON DELETE CASCADE                                                                            |                                                      |
| `variant_id`                  | uuid          | Y    |         | FK → `product_variant.id` ON DELETE SET NULL; must belong to product                                           | NULL = product-level ("any variant")                 |
| `quantity`                    | integer       | N    | 1       | 1–999                                                                                                          | Desired quantity                                     |
| `note`                        | text          | Y    |         | ≤ 500                                                                                                          |                                                      |
| `added_price_amount`          | numeric(19,4) | Y    |         | ≥ 0                                                                                                            | Channel price at add (variant, or product min price) |
| `added_price_currency`        | char(3)       | Y    |         | = channel currency                                                                                             |                                                      |
| `added_channel_id`            | uuid          | Y    |         | FK → `channel.id`                                                                                              |                                                      |
| `lowest_seen_price_amount`    | numeric(19,4) | Y    |         |                                                                                                                | Lowest price since add (for alerts)                  |
| `last_price_alert_at`         | timestamptz   | Y    |         |                                                                                                                |                                                      |
| `last_price_alert_amount`     | numeric(19,4) | Y    |         |                                                                                                                | Price at last alert                                  |
| `last_back_in_stock_alert_at` | timestamptz   | Y    |         |                                                                                                                | Cooldown for `wishlist.item_back_in_stock`           |
| `sort`                        | integer       | N    | 0       |                                                                                                                |                                                      |
| `added_at`                    | timestamptz   | N    | now()   |                                                                                                                |                                                      |
| `updated_at`                  | timestamptz   | N    | now()   |                                                                                                                |                                                      |
| `metadata`                    | jsonb         | N    | '{}'    | 01 §4 limits                                                                                                   | e.g. personalization choices                         |

*`wli` prefix is NEW (registry lists no prefix for `wishlist_item`); see §17.

Indexes: `ux_wishlist_item UNIQUE (environment_id, wishlist_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'))`; `ix_wishlist_item_variant (environment_id, variant_id)`; `ix_wishlist_item_product (environment_id, product_id)`. Max 500 items/wishlist.

### 5.14 `product_review` (`rev`)

| Column                                  | Type        | Null | Default      | Constraints / FK                                                                                                                      | Description                                                                                                                        |
| --------------------------------------- | ----------- | ---- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| ＋ standard columns                     |             |      |              |                                                                                                                                       |                                                                                                                                    |
| `product_id`                            | uuid        | N    |              | FK → `product.id` ON DELETE CASCADE                                                                                                   |                                                                                                                                    |
| `variant_id`                            | uuid        | Y    |              | FK → `product_variant.id` ON DELETE SET NULL                                                                                          | Variant purchased/reviewed                                                                                                         |
| `customer_id`                           | uuid        | Y    |              | FK → `customer.id` ON DELETE SET NULL                                                                                                 | NULL for guest/imported/erased                                                                                                     |
| `author_email`                          | citext      | Y    |              | required when customer_id NULL and source ∈ (storefront, review_request)                                                              | Never exposed to storefront                                                                                                        |
| `author_name`                           | text        | N    |              | 1–100                                                                                                                                 | Display name (default "First L.")                                                                                                  |
| `author_location`                       | text        | Y    |              | ≤ 100                                                                                                                                 | Optional display ("Kraków, PL")                                                                                                    |
| `order_line_id`                         | uuid        | Y    |              | FK → `order_line.id` ON DELETE SET NULL                                                                                               | Verified purchase link                                                                                                             |
| `is_verified_purchase`                  | boolean     | N    | false        |                                                                                                                                       | Computed at submit (§8.12)                                                                                                         |
| `rating`                                | smallint    | N    |              | 1–5                                                                                                                                   |                                                                                                                                    |
| `title`                                 | text        | Y    |              | ≤ 150; plain text                                                                                                                     |                                                                                                                                    |
| `body`                                  | text        | Y    |              | ≤ 5 000; plain text with line breaks; min length `review_settings.min_body_length`                                                    |                                                                                                                                    |
| `locale`                                | text        | N    |              | BCP-47 in `environment_locale`                                                                                                        | Language of review                                                                                                                 |
| `channel_id`                            | uuid        | Y    |              | FK → `channel.id`                                                                                                                     | Channel where submitted                                                                                                            |
| `status`                                | text        | N    | 'pending'    | enum(pending\|published\|rejected)                                                                                                    | §7.5                                                                                                                               |
| `moderation_reason`                     | text        | Y    |              | enum(profanity\|spam\|off_topic\|personal_info\|duplicate\|fake\|reported\|low_rating_review\|unverified\|external_moderation\|other) | Why pending/rejected                                                                                                               |
| `moderation_note`                       | text        | Y    |              | ≤ 1 000                                                                                                                               | Staff-only                                                                                                                         |
| `auto_moderation`                       | jsonb       | N    | '{}'         | §8.13                                                                                                                                 | Filter results `{ "profanity": {"matched": ["…"]}, "spam_score": 0.12, "rules": ["verified","rating>=4"], "decision": "publish" }` |
| `moderated_by_type` / `moderated_by_id` | actor_ref   | Y    |              |                                                                                                                                       |                                                                                                                                    |
| `moderated_at`                          | timestamptz | Y    |              |                                                                                                                                       |                                                                                                                                    |
| `published_at`                          | timestamptz | Y    |              |                                                                                                                                       | First publication                                                                                                                  |
| `is_featured`                           | boolean     | N    | false        |                                                                                                                                       | Pinned to top on storefront                                                                                                        |
| `is_incentivized`                       | boolean     | N    | false        |                                                                                                                                       | Disclosure: author received incentive (e.g. points) — shown as badge                                                               |
| `helpful_count`                         | integer     | N    | 0            |                                                                                                                                       | Cache from `review_vote`                                                                                                           |
| `not_helpful_count`                     | integer     | N    | 0            |                                                                                                                                       |                                                                                                                                    |
| `report_count`                          | integer     | N    | 0            |                                                                                                                                       | Open reports                                                                                                                       |
| `media_count`                           | smallint    | N    | 0            | ≤ 7                                                                                                                                   | Cache                                                                                                                              |
| `content_hash`                          | text        | N    |              | sha256 of normalized body                                                                                                             | Duplicate detection                                                                                                                |
| `source`                                | text        | N    | 'storefront' | enum(storefront\|review_request\|admin\|import\|app)                                                                                  |                                                                                                                                    |
| `submitted_ip`                          | inet        | Y    |              |                                                                                                                                       | Erased after 90 days                                                                                                               |
| `submitted_user_agent`                  | text        | Y    |              | ≤ 512                                                                                                                                 | Erased after 90 days                                                                                                               |
| `edited_at`                             | timestamptz | Y    |              |                                                                                                                                       | Last author edit                                                                                                                   |
| `author_erased`                         | boolean     | N    | false        |                                                                                                                                       | GDPR anonymized                                                                                                                    |
| `deleted_at`                            | timestamptz | Y    |              |                                                                                                                                       | Soft delete                                                                                                                        |

Indexes:

- `ux_review_customer_product UNIQUE (environment_id, product_id, customer_id) WHERE deleted_at IS NULL AND customer_id IS NOT NULL` — BR-F14-40.
- `ux_review_email_product UNIQUE (environment_id, product_id, author_email) WHERE deleted_at IS NULL AND customer_id IS NULL AND author_email IS NOT NULL`.
- `ix_review_product_status (environment_id, product_id, status, published_at DESC)`.
- `ix_review_queue (environment_id, status, created_at)` WHERE status = 'pending'.
- `ix_review_customer (environment_id, customer_id)`.
- `ix_review_content_hash (environment_id, content_hash)`.
- Full-text index on `title || ' ' || body` per `locale` config (dashboard search).

### 5.15 `review_media`

| Column           | Type        | Null | Default   | Constraints / FK                                                  | Description                       |
| ---------------- | ----------- | ---- | --------- | ----------------------------------------------------------------- | --------------------------------- |
| `id`             | uuid        | N    | uuidv7    | PK                                                                |                                   |
| `environment_id` | uuid        | N    |           |                                                                   |                                   |
| `review_id`      | uuid        | N    |           | FK → `product_review.id` ON DELETE CASCADE                        |                                   |
| `asset_id`       | uuid        | N    |           | FK → `asset.id` ON DELETE RESTRICT (F09 `asset_usage` registered) |                                   |
| `kind`           | text        | N    |           | enum(image\|video)                                                | Max 6 images + 1 video per review |
| `status`         | text        | N    | 'pending' | enum(pending\|approved\|rejected)                                 | Media moderated independently     |
| `alt_text`       | text        | Y    |           | ≤ 250                                                             |                                   |
| `sort`           | smallint    | N    | 0         |                                                                   |                                   |
| `created_at`     | timestamptz | N    | now()     |                                                                   |                                   |

Index: `ix_review_media (environment_id, review_id, sort)`.

### 5.16 `review_reply`

| Column                 | Type        | Null | Default | Constraints / FK                                                          | Description                                        |
| ---------------------- | ----------- | ---- | ------- | ------------------------------------------------------------------------- | -------------------------------------------------- |
| ＋ standard columns    |             |      |         |                                                                           |                                                    |
| `review_id`            | uuid        | N    |         | FK → `product_review.id` ON DELETE CASCADE; UNIQUE (one reply per review) |                                                    |
| `body`                 | text        | N    |         | 1–3 000 plain text                                                        |                                                    |
| `author_display_name`  | text        | N    |         | 1–100; default `store_settings.store_name` + " team"                      | Shown publicly                                     |
| `is_public`            | boolean     | N    | true    |                                                                           | false = draft                                      |
| `published_at`         | timestamptz | Y    |         |                                                                           |                                                    |
| `customer_notified_at` | timestamptz | Y    |         |                                                                           | When `review.replied` was emitted with notify flag |

### 5.17 `review_vote`

| Column           | Type        | Null | Default | Constraints / FK                                         | Description |
| ---------------- | ----------- | ---- | ------- | -------------------------------------------------------- | ----------- |
| `id`             | uuid        | N    | uuidv7  | PK                                                       |             |
| `environment_id` | uuid        | N    |         |                                                          |             |
| `review_id`      | uuid        | N    |         | FK → `product_review.id` ON DELETE CASCADE               |             |
| `voter_key`      | text        | N    |         | `cus:<uuid>` or `anon:<sha256(visitor_id or ip+ua+day)>` | Dedup key   |
| `customer_id`    | uuid        | Y    |         | FK → `customer.id` ON DELETE SET NULL                    |             |
| `value`          | text        | N    |         | enum(helpful\|not_helpful)                               |             |
| `created_at`     | timestamptz | N    | now()   |                                                          |             |
| `updated_at`     | timestamptz | N    | now()   |                                                          |             |

Indexes: `ux_review_vote UNIQUE (environment_id, review_id, voter_key)`. Authors cannot vote on their own review.

### 5.18 `product_rating_summary`

Purpose: cached aggregate per product (published reviews only). 1:1 product (row created lazily).

| Column                | Type         | Null | Default | Constraints / FK                             | Description                                         |
| --------------------- | ------------ | ---- | ------- | -------------------------------------------- | --------------------------------------------------- |
| `environment_id`      | uuid         | N    |         |                                              |                                                     |
| `product_id`          | uuid         | N    |         | PK part; FK → `product.id` ON DELETE CASCADE |                                                     |
| `review_count`        | integer      | N    | 0       |                                              | Published reviews                                   |
| `rating_sum`          | integer      | N    | 0       |                                              | Σ rating                                            |
| `rating_average`      | numeric(3,2) | N    | 0       | 0 or 1.00–5.00                               | `rating_sum / review_count` rounded half-up to 2 dp |
| `bayesian_average`    | numeric(4,3) | N    | 0       |                                              | §8.14 — used for "top rated" sorting                |
| `count_1` … `count_5` | integer      | N    | 0       |                                              | Histogram (five columns)                            |
| `verified_count`      | integer      | N    | 0       |                                              |                                                     |
| `with_media_count`    | integer      | N    | 0       |                                              |                                                     |
| `with_text_count`     | integer      | N    | 0       |                                              | Reviews with non-empty body                         |
| `last_published_at`   | timestamptz  | Y    |         |                                              |                                                     |
| `recomputed_at`       | timestamptz  | N    | now()   |                                              |                                                     |
| `updated_at`          | timestamptz  | N    | now()   |                                              |                                                     |

PK `(environment_id, product_id)`; index `(environment_id, bayesian_average DESC)`.

### 5.19 `customer_account_settings` — NEW — not in registry

Purpose: environment-level storefront account, authentication, wishlist and privacy settings (1:1 environment). Not placed in F05 `store_settings` to keep F14 self-contained (§17).

_(F14.3)_ The row is written on the first `customer_account_settings.update`; until then every default applies. F14.3 creates the authentication subset (`password_*`, `require_email_confirmation`, `allow_login_without_confirmation`, `create_guest_profiles`, `guest_claim_mode`, `session_*`, `lockout_*`, `allowed_redirect_urls`, `account_deletion_*`); each later slice adds its own columns. `allow_login_without_confirmation = false` requires `require_email_confirmation = true`.

| Column                                    | Type         | Null | Default                   | Constraints / FK                                                                   | Description                                                                                                                                                                                                                                                            |
| ----------------------------------------- | ------------ | ---- | ------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment_id`                          | uuid         | N    |                           | PK; FK → environment                                                               |                                                                                                                                                                                                                                                                        |
| `password_login_enabled`                  | boolean      | N    | true                      |                                                                                    |                                                                                                                                                                                                                                                                        |
| `default_customer_type_id`                | uuid         | Y    |                           | FK → `customer_type.id` ON DELETE SET NULL                                         | Assigned to new customers (all sources) unless the create call passes a type (03 C-20)                                                                                                                                                                                 |
| `self_selectable_customer_type_ids`       | uuid[]       | N    | `'{}'`                    | each → `customer_type.id`                                                          | Types a shopper may choose at registration (e.g. "Trade account") (BR-F14-67)                                                                                                                                                                                          |
| `password_min_length`                     | smallint     | N    | 8                         | 8–64                                                                               |                                                                                                                                                                                                                                                                        |
| `password_check_breached`                 | boolean      | N    | true                      |                                                                                    | k-anonymity check against breached-password corpus (HIBP range API or offline list)                                                                                                                                                                                    |
| `require_email_confirmation`              | boolean      | N    | true                      |                                                                                    | Send confirmation on signup                                                                                                                                                                                                                                            |
| `allow_login_without_confirmation`        | boolean      | N    | true                      |                                                                                    | If false, unconfirmed accounts cannot obtain tokens (`EMAIL_NOT_CONFIRMED`)                                                                                                                                                                                            |
| `create_guest_profiles`                   | boolean      | N    | true                      |                                                                                    | Create guest profiles for guest orders                                                                                                                                                                                                                                 |
| `guest_claim_mode`                        | text         | N    | 'on_confirmation'         | enum(on_confirmation\|disabled)                                                    | When registering with an email of a guest profile: attach the profile & orders after email ownership is proven, or never (new account; guest profile stays)                                                                                                            |
| `magic_link_enabled`                      | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `email_otp_enabled`                       | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `sms_otp_enabled`                         | boolean      | N    | false                     |                                                                                    | Requires F19 SMS channel config                                                                                                                                                                                                                                        |
| `passwordless_signup_enabled`             | boolean      | N    | true                      |                                                                                    | Magic link / OTP for unknown email creates an account                                                                                                                                                                                                                  |
| `passkeys_enabled`                        | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `webauthn_rp_ids`                         | text[]       | N    | '{}'                      | each a registrable domain; ≤ 10                                                    | Allowed RP IDs (storefront domains)                                                                                                                                                                                                                                    |
| `webauthn_origins`                        | text[]       | N    | '{}'                      | https origins; ≤ 20                                                                | Allowed origins                                                                                                                                                                                                                                                        |
| `social_providers`                        | jsonb        | N    | '[]'                      | schema §5.19.1                                                                     |                                                                                                                                                                                                                                                                        |
| `session_ttl_days`                        | integer      | N    | 30                        | 1–90                                                                               | Sliding session lifetime with "remember me". _(amended, 06 §6: was `refresh_token_ttl_days`; `access_token_ttl_seconds` is removed)_                                                                                                                                   |
| `session_absolute_days`                   | integer      | N    | 90                        | ≥ session ttl; ≤ 365                                                               | Hard cap on a session's life. _(was `refresh_token_absolute_days`)_                                                                                                                                                                                                    |
| `session_ttl_without_remember_hours`      | integer      | N    | 24                        | 1–168                                                                              |                                                                                                                                                                                                                                                                        |
| `lockout_threshold`                       | smallint     | N    | 10                        | 3–50                                                                               | Failed password attempts before lock                                                                                                                                                                                                                                   |
| `lockout_minutes`                         | smallint     | N    | 15                        | 1–1 440                                                                            |                                                                                                                                                                                                                                                                        |
| `allowed_redirect_urls`                   | text[]       | N    | '{}'                      | ≤ 50; https (http allowed only for localhost in non-production envs); prefix match | Allow-list for the optional per-request `redirect_url` override. Default link targets come from F05 `channel.url_templates` (`account_confirmation`, `password_reset`, `password_set`, `magic_link`, `email_change_confirmation`, `wishlist_shared`, `review_request`) |
| `account_deletion_path`                   | text         | N    | '/account/delete/confirm' | starts with `/`                                                                    | Path (appended to the channel base URL) for the deletion-confirmation link (F05 has no template key for it)                                                                                                                                                            |
| `account_deletion_grace_days`             | smallint     | N    | 14                        | 0–90                                                                               | Erasure delay after a customer deletion request                                                                                                                                                                                                                        |
| `require_phone_on_signup`                 | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `collect_birth_date`                      | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `collect_gender`                          | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `min_signup_age_years`                    | smallint     | N    | 13                        | 13–21                                                                              | Applied when birth date collected                                                                                                                                                                                                                                      |
| `impersonation_enabled`                   | boolean      | N    | true                      |                                                                                    |                                                                                                                                                                                                                                                                        |
| `impersonation_max_minutes`               | smallint     | N    | 30                        | 5–120                                                                              |                                                                                                                                                                                                                                                                        |
| `impersonation_allow_checkout_completion` | boolean      | N    | false                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `impersonation_path`                      | text         | N    | '/impersonate'            | starts with `/`, ≤ 200                                                             | Storefront path that consumes the impersonation token from the URL fragment                                                                                                                                                                                            |
| `max_wishlists_per_customer`              | smallint     | N    | 20                        | 1–100                                                                              |                                                                                                                                                                                                                                                                        |
| `anonymous_wishlist_ttl_days`             | smallint     | N    | 90                        | 1–365                                                                              |                                                                                                                                                                                                                                                                        |
| `price_drop_threshold_percent`            | numeric(7,4) | N    | 5.0000                    | 0.5–90                                                                             | Minimum drop vs added/last-alerted price                                                                                                                                                                                                                               |
| `price_drop_cooldown_days`                | smallint     | N    | 7                         | 1–90                                                                               | Per item                                                                                                                                                                                                                                                               |
| `gdpr_export_link_ttl_days`               | smallint     | N    | 7                         | 1–7                                                                                | How long the file and its links live; F09 signs links for 7 days at most |
| `financial_retention_years`               | smallint     | N    | 10                        | 0–15                                                                               | Retention of invoices/financial order data during erasure                                                                                                                                                                                                              |
| `stats_reporting_currency`                | char(3)      | Y    |                           | FK → currency                                                                      | Overrides F05 reporting currency for LTV                                                                                                                                                                                                                               |
| `updated_at`                              | timestamptz  | N    | now()                     |                                                                                    |                                                                                                                                                                                                                                                                        |
| `updated_by_type` / `updated_by_id`       | actor_ref    | Y    |                           |                                                                                    |                                                                                                                                                                                                                                                                        |
| `version`                                 | integer      | N    | 1                         |                                                                                    |                                                                                                                                                                                                                                                                        |

#### 5.19.1 `social_providers` JSON

```json
[
  {
    "provider": "google",
    "provider_key": "google",
    "enabled": true,
    "client_id": "1234.apps.googleusercontent.com",
    "client_secret_ref": "sec_…",
    "scopes": ["openid", "email", "profile"],
    "auto_link_verified_email": true,
    "allowed_redirect_uris": ["https://shop.example.com/auth/callback/google"]
  },
  {
    "provider": "apple",
    "provider_key": "apple",
    "enabled": true,
    "client_id": "com.example.shop.web",
    "team_id": "ABCDE12345",
    "key_id": "XYZ987",
    "private_key_ref": "sec_…",
    "auto_link_verified_email": true,
    "allowed_redirect_uris": ["https://shop.example.com/auth/callback/apple"]
  },
  {
    "provider": "facebook",
    "provider_key": "facebook",
    "enabled": false,
    "client_id": "998877",
    "client_secret_ref": "sec_…",
    "auto_link_verified_email": false,
    "allowed_redirect_uris": []
  },
  {
    "provider": "oidc",
    "provider_key": "acme-sso",
    "display_name": "ACME employees",
    "enabled": true,
    "issuer": "https://login.acme.com",
    "client_id": "shop",
    "client_secret_ref": "sec_…",
    "scopes": ["openid", "email", "profile"],
    "auto_link_verified_email": true,
    "auto_join_group_ids": ["cgr_…"],
    "allowed_redirect_uris": ["https://b2b.example.com/cb"]
  }
]
```

Secrets are written through `secret_ref` (01 §5) — write-only, API returns `"client_secret_set": true, "client_secret_last4": "…f3a1"`. Max 10 providers.

### 5.20 `review_settings` — NEW — not in registry

1:1 environment.

| Column                                  | Type         | Null | Default                   | Constraints / FK                                                | Description                                                             |
| --------------------------------------- | ------------ | ---- | ------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `environment_id`                        | uuid         | N    |                           | PK                                                              |                                                                         |
| `reviews_enabled`                       | boolean      | N    | true                      |                                                                 | Master switch (storefront ops return `FEATURE_DISABLED`)                |
| `allow_guest_reviews`                   | boolean      | N    | false                     |                                                                 | Guests may review with email (always allowed with a valid review token) |
| `require_verified_purchase`             | boolean      | N    | false                     |                                                                 | Only verified purchasers may review                                     |
| `verified_requires_fulfillment`         | boolean      | N    | true                      |                                                                 | Order line must be (partially) fulfilled                                |
| `verified_excludes_refunded`            | boolean      | N    | true                      |                                                                 | Fully refunded/returned line does not verify                            |
| `min_body_length`                       | smallint     | N    | 0                         | 0–1 000                                                         |                                                                         |
| `max_body_length`                       | smallint     | N    | 5000                      | 100–5 000                                                       |                                                                         |
| `require_title`                         | boolean      | N    | false                     |                                                                 |                                                                         |
| `allow_media`                           | boolean      | N    | true                      |                                                                 |                                                                         |
| `max_images`                            | smallint     | N    | 6                         | 0–10                                                            |                                                                         |
| `allow_video`                           | boolean      | N    | false                     |                                                                 |                                                                         |
| `max_video_seconds`                     | smallint     | N    | 60                        | 5–300                                                           |                                                                         |
| `auto_publish_mode`                     | text         | N    | 'rules'                   | enum(never\|always\|rules)                                      |                                                                         |
| `auto_publish_rules`                    | jsonb        | N    | see §8.13                 |                                                                 |                                                                         |
| `profanity_filter_enabled`              | boolean      | N    | true                      |                                                                 |                                                                         |
| `profanity_custom_words`                | text[]       | N    | '{}'                      | ≤ 1 000 entries, each ≤ 64                                      | Merchant blocklist (applies to all locales)                             |
| `profanity_allow_words`                 | text[]       | N    | '{}'                      | ≤ 500                                                           | Exceptions (Scunthorpe problem)                                         |
| `profanity_action`                      | text         | N    | 'hold'                    | enum(hold\|reject\|mask)                                        | `mask` publishes with `***`                                             |
| `spam_filter_enabled`                   | boolean      | N    | true                      |                                                                 |                                                                         |
| `spam_hold_threshold`                   | numeric(3,2) | N    | 0.50                      | 0–1                                                             |                                                                         |
| `spam_reject_threshold`                 | numeric(3,2) | N    | 0.90                      | ≥ hold                                                          |                                                                         |
| `external_moderation_enabled`           | boolean      | N    | false                     |                                                                 | Calls sync hook `review.moderate` (§9.4)                                |
| `report_auto_hide_threshold`            | smallint     | N    | 3                         | 1–100; 0 disables                                               | Distinct open reports → back to pending                                 |
| `allow_author_edit`                     | boolean      | N    | true                      |                                                                 | Author may edit; edit re-runs moderation                                |
| `edit_window_days`                      | smallint     | N    | 30                        | 0–365                                                           |                                                                         |
| `request_enabled`                       | boolean      | N    | true                      |                                                                 | Emit `review.request_due`                                               |
| `request_delay_days`                    | smallint     | N    | 7                         | 0–90                                                            | After delivery                                                          |
| `request_fallback_days_after_fulfilled` | smallint     | N    | 14                        | 0–120                                                           | When no delivery event arrives                                          |
| `request_token_ttl_days`                | smallint     | N    | 60                        | 7–365                                                           |                                                                         |
| `request_max_products`                  | smallint     | N    | 5                         | 1–20                                                            | Lines per request                                                       |
| `structured_data_enabled`               | boolean      | N    | true                      |                                                                 | Provide AggregateRating to F07/F21                                      |
| `structured_data_min_reviews`           | smallint     | N    | 1                         | 1–100                                                           |                                                                         |
| `structured_data_max_reviews`           | smallint     | N    | 5                         | 0–20                                                            | Individual `Review` items in JSON-LD                                    |
| `display_name_format`                   | text         | N    | 'first_name_last_initial' | enum(first_name_last_initial\|first_name\|full_name\|anonymous) | Default author_name                                                     |
| `bayesian_prior_weight`                 | smallint     | N    | 10                        | 0–1 000                                                         | `C` in §8.14                                                            |
| `updated_at`                            | timestamptz  | N    | now()                     |                                                                 |                                                                         |
| `version`                               | integer      | N    | 1                         |                                                                 |                                                                         |

### 5.21 `review_report` — NEW — not in registry

| Column                                | Type        | Null | Default | Constraints / FK                                             | Description |
| ------------------------------------- | ----------- | ---- | ------- | ------------------------------------------------------------ | ----------- |
| `id`                                  | uuid        | N    | uuidv7  | PK (prefix `rrp`, NEW)                                       |             |
| `environment_id`                      | uuid        | N    |         |                                                              |             |
| `review_id`                           | uuid        | N    |         | FK → `product_review.id` ON DELETE CASCADE                   |             |
| `reporter_key`                        | text        | N    |         | as `review_vote.voter_key`                                   |             |
| `customer_id`                         | uuid        | Y    |         | FK → `customer.id` ON DELETE SET NULL                        |             |
| `reason`                              | text        | N    |         | enum(spam\|offensive\|off_topic\|fake\|personal_info\|other) |             |
| `comment`                             | text        | Y    |         | ≤ 500                                                        |             |
| `status`                              | text        | N    | 'open'  | enum(open\|dismissed\|upheld)                                |             |
| `resolved_by_type` / `resolved_by_id` | actor_ref   | Y    |         |                                                              |             |
| `resolved_at`                         | timestamptz | Y    |         |                                                              |             |
| `created_at`                          | timestamptz | N    | now()   |                                                              |             |

Indexes: `ux_review_report UNIQUE (environment_id, review_id, reporter_key)`; `ix_review_report_open (environment_id, status, created_at)`.

### 5.23 `customer_type` (`cty`) — NEW (03 C-20)

Purpose: groups customers that share a set of typed attributes (Saleor "Customer Types"), e.g. _Retail_, _Trade / Tailor_, _VIP client_, _Made-to-measure client_ (with chest/waist/inseam measurements). Defines **which fields** a customer has; it does **not** drive pricing or eligibility (that is `customer_group`, §5.7).

| Column               | Type    | Null | Default | Constraints / FK                                                                        | Description  |
| -------------------- | ------- | ---- | ------- | --------------------------------------------------------------------------------------- | ------------ |
| ＋ standard columns  |         |      |         |                                                                                         |              |
| `name`               | text    | N    |         | ≤ 120; UNIQUE (environment_id, lower(name))                                             |              |
| `slug`               | text    | N    |         | `^[a-z0-9-]{1,100}$`; UNIQUE (environment_id, slug)                                     |              |
| `description`        | text    | Y    |         | ≤ 500                                                                                   | Staff-facing |
| `is_default`         | boolean | N    | false   | at most one true per env (mirrors `customer_account_settings.default_customer_type_id`) |              |
| `customers_count`    | integer | N    | 0       | cache                                                                                   |              |
| `external_reference` | text    | Y    |         | ≤ 255; unique per env when not null                                                     |              |

Limits: ≤ 50 customer types and ≤ 100 attributes per type per environment.

### 5.24 `customer_type_attribute` — NEW (03 C-20)

| Column                     | Type     | Null | Default | Constraints / FK                                                                                                   | Description                                                            |
| -------------------------- | -------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `environment_id`           | uuid     | N    |         |                                                                                                                    |                                                                        |
| `customer_type_id`         | uuid     | N    |         | PK part; FK → customer_type.id ON DELETE CASCADE                                                                   |                                                                        |
| `attribute_id`             | uuid     | N    |         | PK part; FK → attribute.id ON DELETE CASCADE; attribute.attribute_type = customer_type (`ATTRIBUTE_TYPE_MISMATCH`) |                                                                        |
| `sort_order`               | smallint | N    | 0       |                                                                                                                    | Form order                                                             |
| `editable_by_customer`     | boolean  | N    | false   |                                                                                                                    | Customer may set it via Storefront `customer.me_update` / registration |
| `required_at_registration` | boolean  | N    | false   | only if `editable_by_customer`                                                                                     | Storefront `customer.register` rejects missing value (`REQUIRED`)      |
| `group_label`              | text     | Y    |         | ≤ 60                                                                                                               | Optional section heading in forms ("Measurements")                     |

PK `(customer_type_id, attribute_id)`. Index `(environment_id, attribute_id)`.

### 5.22 ER diagram

```mermaid
erDiagram
    customer ||--o{ customer_address : "has"
    customer ||--o| customer_address : "default billing/shipping"
    customer ||--o| customer_login : "signs in as"
    customer ||--o{ customer_credential : "authenticates with"
    customer ||--o{ customer_identity : "linked social"
    customer ||--o{ customer_session : "sessions"
    customer ||--o{ customer_token : "one-time tokens"
    customer ||--o{ customer_group_member : "member of"
    customer_group ||--o{ customer_group_member : "members"
    customer ||--o{ customer_event : "timeline"
    customer ||--o{ customer_note : "notes"
    customer ||--o{ gdpr_request : "subject of"
    customer ||--o{ wishlist : "owns"
    wishlist ||--o{ wishlist_item : "contains"
    product ||--o{ wishlist_item : "wished"
    product_variant |o--o{ wishlist_item : "wished variant"
    customer |o--o{ product_review : "writes"
    product ||--o{ product_review : "reviewed"
    order_line |o--o{ product_review : "verifies"
    product_review ||--o{ review_media : "media"
    asset ||--o{ review_media : "file"
    product_review ||--o| review_reply : "merchant reply"
    product_review ||--o{ review_vote : "votes"
    product_review ||--o{ review_report : "reports"
    product ||--o| product_rating_summary : "summary"
    customer |o--o| customer : "merged_into"
    customer_type ||--o{ customer : "types"
    customer_type ||--o{ customer_type_attribute : "defines"
    attribute ||--o{ customer_type_attribute : "assigned"
    customer ||--o{ customer_attribute_value : "values (F06)"
    user_account |o--o{ customer_session : "impersonates"
    sales_order }o--|| customer : "placed by"
    visitor |o--o{ wishlist : "anonymous"
```

---

## 6. Business rules & invariants

### 6.1 Profile & identity

- **BR-F14-01** Email is unique per environment among customers with status `active` or `disabled` (guest profiles included). Comparison is case-insensitive (citext) after trimming and IDNA-normalizing the domain. Gmail-style dot/plus variants are **distinct** for uniqueness (only duplicate detection treats them as similar, §8.8).
- **BR-F14-02** _(amended, 06 §6.3)_ A customer is a _registered account_ iff `is_guest_profile = false` and it has a `customer_login` row. A guest profile has no login, credentials or identities, with one exception: a guest profile that is being claimed has an unconfirmed `customer_login`, stays `is_guest_profile = true` and cannot sign in until the email is confirmed (§8.9). Confirmation flips `is_guest_profile` to false in the same transaction.
- **BR-F14-03** `default_billing_address_id` and `default_shipping_address_id` must reference addresses of the same customer.
- **BR-F14-04** Phone numbers are stored E.164. Invalid input ⇒ `INVALID_PHONE`. Phone is **not** unique (households share phones), but SMS-OTP login requires the phone to be confirmed and unique among `is_phone_confirmed = true` customers (`PHONE_ALREADY_IN_USE`).
- **BR-F14-05** `status = disabled` ⇒ all sessions revoked immediately, token creation fails with `ACCOUNT_DISABLED`, checkout attach fails with `ACCOUNT_DISABLED`. Orders, reviews, wishlists remain.
- **BR-F14-06** `status ∈ {deleted, merged, erased}` rows are read-only (except erasure pipeline and `customer.restore` for `deleted` within grace period).
- **BR-F14-07** `vat_id` format validated per country prefix (EU VIES patterns); `vat_id_status` is set by F12/F24 validation; F14 never trusts storefront-supplied status.
- **BR-F14-08** Customer `tags` are lowercased and deduplicated; max 50.
- **BR-F14-09** `note` and `customer_note` are never exposed via Storefront API.
- **BR-F14-10** Stats columns are written only by the stats recompute job (§8.3), never by API input; imports may seed them only with `import_mode = historical` (F23).

### 6.2 Authentication

- **BR-F14-15** _(amended)_ Every authentication method results in the same `SessionToken` (§8.7, §9.5). `customer_session.auth_method` records the method.
- **BR-F14-16** Password hashing: argon2id (m = 19 456 KiB, t = 2, p = 1, 16-byte salt). Imported legacy hashes are verified with their algorithm and rehashed on successful login.
- **BR-F14-17** Password policy: length `password_min_length`..128 (Unicode NFC, counted in code points); must not equal the email or contain the email local-part (≥ 4 chars); must not be in the breached corpus when `password_check_breached`. No composition rules (NIST 800-63B).
- **BR-F14-18** Login errors never reveal whether an email exists: wrong email and wrong password both return `INVALID_CREDENTIALS`. Password-reset/magic-link/OTP requests always return success (`accepted: true`) regardless of existence.
- **BR-F14-19** Lockout: after `lockout_threshold` consecutive failed password attempts, `login_locked_until = now() + lockout_minutes` (doubling on each subsequent lock within 24 h, max 24 h). During lock, password login returns `INVALID_CREDENTIALS` (not a distinct code) and the event `login_locked` is recorded; magic link / OTP / passkey / social still work (they prove possession).
- **BR-F14-20** One-time tokens are single-use, stored hashed, and invalidated when a newer token of the same kind for the same target is issued.
- **BR-F14-21** OTP: 6 digits, ≤ 5 verification attempts per code, resend cooldown 60 s, ≤ 5 codes per target per hour, ≤ 20 per IP per hour.
- **BR-F14-22** Redirect URLs in emails must prefix-match `allowed_redirect_urls`; otherwise `INVALID_REDIRECT_URL`.
- **BR-F14-23** Password change, password reset, email change and disabling revoke **all other** sessions (password reset revokes all, including current).
- **BR-F14-24** _(amended, 06 §6)_ A session has one opaque token for its whole life; there are no refresh tokens and nothing rotates. Using the session slides `expires_at` forward, never past `absolute_expires_at`.
- **BR-F14-25** Social login: if no identity exists for `(provider_key, sub)`: (a) provider email verified AND `auto_link_verified_email` AND a customer with that email exists ⇒ link and sign in (and claim a guest profile per §8.9); (b) email exists but not auto-linkable ⇒ `ACCOUNT_EXISTS_LINK_REQUIRED` (shopper must sign in with an existing method and call `customer.identity_link`); (c) no customer ⇒ create account (`source = social`), `is_email_confirmed = email_verified`.
- **BR-F14-26** A customer must keep at least one sign-in method; unlinking the last identity/passkey without password fails with `LAST_SIGN_IN_METHOD`.
- **BR-F14-27** Passkeys: registration requires an authenticated session younger than 10 minutes (re-auth); `sign_count` decreasing (non-zero) ⇒ reject and flag credential (`PASSKEY_CLONED`).
- **BR-F14-28** Email change requires recent auth (≤ 10 min) or password; confirmation token goes to the **new** email; the old email receives a notification (event `customer.email_changed` with `previous_email`); the new email must be unique.
- **BR-F14-29** Account deletion by the shopper: requires confirmation token; on confirmation → status `deleted`, sessions revoked, `gdpr_request(type=erasure, scheduled_for = now + account_deletion_grace_days)`. Every deletion opens one, also `customer.delete` by staff. Shopper cannot log in during grace; staff can `customer.restore` (cancels the erasure).

### 6.3 Impersonation

- **BR-F14-30** Requires permission `customers:impersonate`, `impersonation_enabled`, customer status `active`, and a reason (10–500 chars). Not allowed for customers with status ≠ active or for guest profiles (no account to see).
- **BR-F14-31** _(amended)_ Impersonation sessions: `kind = impersonation`, `auth_method = impersonation`, no sliding extension, lifetime = `min(impersonation_max_minutes, 120)`; `impersonator_user_id` is the staff user.
- **BR-F14-32** While impersonating, the following operations are forbidden (`IMPERSONATION_FORBIDDEN`): password/email/phone change, credential & identity management, account deletion, GDPR export, session listing/revocation, saved payment method listing/creation/deletion (F16), checkout completion unless `impersonation_allow_checkout_completion`, review submission/votes/reports.
- **BR-F14-33** Every impersonation start/end writes `customer_event` + `audit_log_entry`; every mutation performed with an impersonation token records actor `{type: customer, id}` plus `on_behalf_of_user_id` in audit metadata.
- **BR-F14-34** Ending: explicit `customer.impersonation_end`, expiry, or staff permission revoked (next request fails `PERMISSION_DENIED`).

### 6.4 Groups

- **BR-F14-35** Static group membership is changed only via add/remove operations (manual, import, api, signup default). Rule-based membership is computed only (add/remove ops return `GROUP_IS_RULE_BASED`).
- **BR-F14-36** Rule evaluation is deterministic and uses only F14 data + cached stats + F20 tier (`loyalty_tier` condition, read via F20 contract) + F19 consent status (read via F19). No behavioural events (use F19 segments for that).
- **BR-F14-37** Membership change emits `customer.group_membership_changed` (one event per customer per recompute batch, with `added`/`removed` group ids).
- **BR-F14-38** Archived groups are ignored by F12/F13 resolution but retain members; deleting a group referenced by price lists/promotions/tax exemptions fails with `DEPENDENCY` (checked via F12/F13 reference lookups) unless `force=true` and the caller has `price_lists:write` + `discounts:write`.
- **BR-F14-39** Pricing context (`customer.resolve_pricing_context`) returns only `active` groups; `valid_until` in the past ⇒ not a member.

### 6.5 Reviews

- **BR-F14-40** One review per product per customer (or per author_email for guests), counting non-deleted reviews in any status. A rejected review may be edited by the author (if `allow_author_edit`) and is then re-moderated.
- **BR-F14-41** Authors may submit only when: `reviews_enabled`; product exists and is published in ≥ 1 channel (or the author has a verified order line for it); author authenticated **or** guest reviews allowed **or** valid review token; `require_verified_purchase` ⇒ verification passes.
- **BR-F14-42** Rating integer 1–5; title ≤ 150; body within min/max; locale in `environment_locale` (default = request locale); media within limits; URLs in body count toward spam score.
- **BR-F14-43** Verified purchase is computed server-side only (§8.12) — never accepted from input. Staff-created/imported reviews may set `is_verified_purchase` only with a valid `order_line_id` or `import_mode = historical`.
- **BR-F14-44** Only `published` reviews count in `product_rating_summary` and appear on the storefront. Summary updates are transactional with status/rating changes.
- **BR-F14-45** Merchant reply: one per review; editing keeps `published_at`; deleting is allowed.
- **BR-F14-46** Votes: one per voter per review (changeable); authors cannot vote their own review (`CANNOT_VOTE_OWN_REVIEW`); votes on non-published reviews rejected.
- **BR-F14-47** Reports: one per reporter per review; when open distinct reports ≥ `report_auto_hide_threshold`, a published review moves to `pending` with `moderation_reason = reported` (event `review.unpublished`).
- **BR-F14-48** `is_incentivized` is set automatically when the review was created via an incentive campaign (review token with `incentive=true`) or when F20 awards points for it with a pre-announced incentive; shown as a disclosure badge.
- **BR-F14-49** Review media must be uploaded through F09 upload sessions created by `review.media_upload_create` (images ≤ 10 MB jpeg/png/webp/heic; video ≤ 100 MB mp4/mov, duration ≤ `max_video_seconds`); media are private until the review and the media item are approved.

### 6.6 Wishlists

- **BR-F14-50** Each registered customer has at most one default wishlist (created lazily on first add without explicit list).
- **BR-F14-51** Item uniqueness per (wishlist, product, variant-or-null); adding an existing item updates quantity (if given) and `updated_at`, not `added_price`.
- **BR-F14-52** `added_price_amount` = variant price in the wishlist's channel at add time (or product's min variant price if variant NULL), after catalogue promotions (F13 `discounted price`) — i.e. the price the shopper saw.
- **BR-F14-53** Shared wishlists are read-only for viewers; viewers never see owner email; owner display name is first name only.
- **BR-F14-54** Anonymous wishlists are accessible only with the anonymous token; on sign-in they are merged into the customer's default wishlist (§8.10) and deleted.
- **BR-F14-55** Products unpublished/deleted: items remain (shown as "unavailable") until the product is hard-deleted (cascade).

### 6.7 Privacy

- **BR-F14-60** Erasure never deletes financial records (orders, payments, invoices, refunds, gift card/store credit ledgers); it anonymizes PII in them (§8.16).
- **BR-F14-61** Erasure is irreversible; requires `customers:erase`; staff-initiated erasure requires a `legal_basis_note`.
- **BR-F14-62** Export bundles are generated within 24 h (target < 15 min) and available for `gdpr_export_link_ttl_days`; download requires either the authenticated customer or staff with `customers:export`.
- **BR-F14-63** Consent records remain with F19; erasure asks F19 to anonymize the subject but keep consent proof (hashed email + timestamps) to demonstrate lawful processing.
- **BR-F14-64** (03 C-20) Customer type change (`customer.update` with `customer_type_id`, or bulk "Change type"): values of attributes not in the new type are deleted; the response and `customer.updated` list them in `changes.attributes_removed`. The dashboard confirms first ("3 fields will be cleared: Chest, Waist, Inseam").
- **BR-F14-65** A customer type with customers cannot be deleted (`IN_USE`, `details.customers_count`) unless `reassign_to_customer_type_id` (or `null`) is passed; reassignment runs as a background job applying BR-F14-64. The default type cannot be deleted (`IS_DEFAULT`).
- **BR-F14-66** Customer-type attribute values follow F06 rules (BR-F06-41…43). They are personal data: GDPR export section `customer.attributes`, deleted on erasure, merged by `customer.merge` (target keeps its own value per attribute; source values copied only where the target has none and the attribute is in the target's type).
- **BR-F14-67** Guest profiles (R-07) get the default type like registered customers; storefront `register` may pass `customer_type` only if listed in `customer_account_settings.self_selectable_customer_type_ids` (default empty → always the default type).

---

## 7. State machines

### 7.1 Customer status

```mermaid
stateDiagram-v2
    [*] --> active : register / guest profile / admin create / import
    active --> disabled : customer.disable (staff)
    disabled --> active : customer.enable (staff)
    active --> deleted : deletion confirmed (shopper) / customer.delete (staff)
    disabled --> deleted : customer.delete (staff)
    deleted --> active : customer.restore (within grace, erasure not started)
    deleted --> erased : erasure job completes
    active --> erased : staff immediate erasure (customers:erase)
    disabled --> erased : staff immediate erasure
    active --> merged : customer.merge (as source)
    disabled --> merged : customer.merge (as source)
    merged --> [*]
    erased --> [*]
```

Orthogonal flag: `is_guest_profile` (true → false on claim or when staff sets a password / sends set-password invite which is accepted).

### 7.2 One-time token

```mermaid
stateDiagram-v2
    [*] --> issued
    issued --> consumed : verify ok (single use)
    issued --> invalidated : newer token same kind/target · password changed · account disabled
    issued --> expired : now > expires_at
    issued --> locked : OTP attempts ≥ 5
    consumed --> [*]
    invalidated --> [*]
    expired --> [*]
    locked --> [*]
```

(`locked`/`expired` are derived states; `invalidated_at` stores invalidation and lock.)

### 7.3 Customer session

```mermaid
stateDiagram-v2
    [*] --> active : token_create (any method)
    active --> active : use (slide expires_at ≤ absolute_expires_at)
    active --> revoked : logout · logout_all · password change · disabled · staff revoke · merge
    active --> expired : now > expires_at or > absolute_expires_at
    revoked --> [*]
    expired --> [*]
```

### 7.4 GDPR request

```mermaid
stateDiagram-v2
    [*] --> pending : export (staff, API, signed-in customer)
    [*] --> scheduled : erasure (scheduled_for = now + grace, or now when immediate)
    pending --> processing : job, within a minute
    scheduled --> processing : scheduled_for reached and no open orders (E16)
    pending --> cancelled : staff cancel
    scheduled --> cancelled : customer.restore / staff cancel
    pending --> rejected : staff rejects (reason)
    scheduled --> rejected : staff rejects (reason)
    processing --> completed : all sections completed
    processing --> failed : a section failed 5 times, or the export file could not be stored
    failed --> processing : staff retry (completed sections are not run again)
    completed --> [*]
```

A guest cannot ask by themselves yet: that needs a confirmation by email (`pending_verification`, 72 h) and a storefront page for it. Staff create the request with `subject_email` instead.

### 7.5 Review

```mermaid
stateDiagram-v2
    [*] --> pending : submitted (auto rules not satisfied / hold)
    [*] --> published : submitted + auto-publish decision
    [*] --> rejected : submitted + auto-reject (spam ≥ reject threshold, profanity_action=reject)
    pending --> published : approve (staff / external moderation)
    pending --> rejected : reject (reason)
    published --> pending : author edit (re-moderation) · reports ≥ threshold · staff unpublish
    published --> rejected : staff reject
    rejected --> pending : author edits (if allowed) · staff reopen
    rejected --> published : staff approve
    pending --> deleted : author/staff delete
    published --> deleted : author/staff delete
    rejected --> deleted : staff delete
    deleted --> [*]
```

`deleted` = `deleted_at` set (soft). Summary is updated on every transition into/out of `published` and on rating change while published.

### 7.6 Customer group recompute

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> queued : rules changed · nightly schedule · manual recompute
    queued --> running : worker picks up
    running --> idle : success (last_recomputed_at)
    running --> failed : error
    failed --> queued : retry (backoff 1, 5, 30 min) / manual
```

### 7.7 Review report

```mermaid
stateDiagram-v2
    [*] --> open
    open --> dismissed : staff dismisses (review stays / returns to published)
    open --> upheld : staff rejects review / review deleted
    dismissed --> [*]
    upheld --> [*]
```

---

## 8. Algorithms & computations

### 8.1 Email & phone normalization

```
normalize_email(raw):
  s = trim(raw); if len(s) > 254 → INVALID_EMAIL
  local, domain = rsplit(s, '@', 1)  (missing '@' → INVALID_EMAIL)
  domain = idna_encode(lowercase(domain))          # punycode
  if not rfc5322_dot_atom(local) or not valid_hostname(domain) → INVALID_EMAIL
  if domain has no MX/A record and settings.verify_mx (non-blocking, cached) → warning only
  return local + '@' + domain                       # case of local kept; citext compares case-insensitively

normalize_phone(raw, default_country):
  p = libphonenumber.parse(raw, default_country)
  if !is_valid_number(p) → INVALID_PHONE
  return format_e164(p)
```

_As built:_ there is no phone number library in `04-tech-stack.md`, so `normalize_phone` removes spaces, dots, dashes and brackets, turns a leading `00` into `+` and reads a number without `+` in `default_country`: the trunk `0` is dropped and the country's calling code (`country.phone_prefix`, F05) put in front (`061 123 456` in BA → `+38761123456`). The result must be E.164 (`+`, 7–15 digits); per-country validity waits for a library entry in §9 of the tech stack. Addresses (also the F15 checkout addresses) use their own country as `default_country`; a customer's own phone (no address) has none, so it needs `+` or `00`.

### 8.2 Address normalization & hash

```
address_hash(a):
  fields = [a.first_name, a.last_name, a.company_name, a.street_address_1, a.street_address_2,
            a.city, a.city_area, a.postal_code, a.country, a.country_area]
  norm = map(fields, f -> collapse_spaces(lower(unaccent(coalesce(f,'')))))
  norm.postal_code = remove_spaces_and_dashes(norm.postal_code)
  return sha256(join(norm, '|'))
```

Address validation (`validate_address(a, channel)`): required fields & postal regex per country from i18n address data; `country` must be in `channel_country` when used for checkout (F15 enforces); `country_area` mapped to ISO code if a name is supplied. Errors are field-scoped (`field: "postal_code", code: INVALID_POSTAL_CODE`).

### 8.3 Customer stats recompute

Triggered by consumed events `order.created`, `order.paid`, `order.cancelled`, `order.refunded`, `order.return.completed`, `customer.merged`; debounced per customer (30 s) and a nightly full pass.

```

*(F14.6)* Orders are read through the F18 read contract `CustomerOrderHistory` (`summariesOf`, `completedReturnsOf`, `ordersOf`; apps/api `customers/ports.ts`). Until F18 exists the port answers "no orders" and the order-event consumers are not registered (F18 declares `order.*` first); `customer.stats_recompute` and the claim already use the port. The reporting currency is the default channel's currency until `stats_reporting_currency` (and F22's setting) exist; other currencies convert with the F05 rate in effect now, and a currency without a rate is left out of the lifetime value and named in the audit context. `customer.stats_updated` is emitted only when a stats value changed; the 5-minute throttle waits for the consumers.
recompute_stats(customer_id):
  orders = F18.query(customer_id, status NOT IN (draft, cancelled, expired), origin != 'reissue')
  per_currency = {}
  for o in orders:
     c = per_currency[o.currency] ||= {orders_count:0,total_spent:0,refunded:0,last_order_at:null}
     c.orders_count += 1
     c.total_spent  += o.total_gross_amount
     c.refunded     += o.total_refunded_amount        # F18 field (executed refunds)
     c.last_order_at = max(c.last_order_at, o.placed_at)
  for c in per_currency: c.net_spent = c.total_spent - c.refunded; c.aov = round(c.net_spent / c.orders_count, currency.decimals)
  rc = settings.stats_reporting_currency ?? F22.analytics_settings.reporting_currency ?? default channel currency
  ltv = Σ convert(c.net_spent, from=cur, to=rc, rate = exchange_rate at recompute date; missing rate → skip & flag)
  update customer set orders_count = Σ c.orders_count, spend_stats = per_currency, ltv_amount = round(ltv,rc.decimals),
       ltv_currency = rc, aov_amount = orders_count>0 ? round(ltv/orders_count) : 0,
       first_order_at = min(placed_at), last_order_at = max(placed_at), last_order_id = argmax,
       returns_count = F18.count_completed_returns(customer_id),
       refunded_amount = Σ convert(c.refunded), stats_refreshed_at = now()
  if any rule-based group references stats fields → enqueue evaluate_groups(customer_id)
  emit customer.stats_updated (throttled 1/customer/5 min); stats changes never emit customer.updated
```

### 8.4 RFM scoring (nightly, per environment, store timezone 02:00)

```

*(F14.6)* Quintiles are `ceil(5 × cume_dist())` over the window, so equal values share a score. `F_raw` is the cached `orders_count` (all time) until F18 gives a 730-day count. The job is `customers.rfm`, scheduled by the worker every 24 h and processed by the API (`CustomersModule`); running it at 02:00 store time waits for per-store scheduling. Scoring writes the `rfm_*` columns only and emits no event.
population = customers with status in (active, disabled) and last_order_at >= now() - 730 days
if |population| < 50: set all rfm_* = NULL, rfm_segment = 'new' for customers with orders_count = 1, else NULL; return
R_raw = days_since(last_order_at)      # lower is better
F_raw = orders_count (last 730 days)
M_raw = ltv_amount
R = 6 - ntile(5) over (order by R_raw asc)   → 5 = most recent    # ties: same score using rank-based quantiles
F = ntile(5) over (order by F_raw asc)
M = ntile(5) over (order by M_raw asc)
segment = first matching row of table below
customers outside population with orders → R=1,F/M computed vs population thresholds, segment 'lost'
```

| Segment            | Rule (R, F, M)              |
| ------------------ | --------------------------- |
| champions          | R ≥ 4 and F ≥ 4 and M ≥ 4   |
| loyal              | R ≥ 3 and F ≥ 4             |
| cannot_lose        | R ≤ 2 and F ≥ 4 and M ≥ 4   |
| at_risk            | R ≤ 2 and F ≥ 3             |
| potential_loyalist | R ≥ 4 and F between 2 and 3 |
| new                | R ≥ 4 and F = 1             |
| promising          | R = 3 and F = 1             |
| need_attention     | R = 3 and F between 2 and 3 |
| about_to_sleep     | R = 2 and F ≤ 2             |
| hibernating        | R = 1 and F between 2 and 3 |
| lost               | otherwise                   |

### 8.5 Customer group rules

#### 8.5.1 Predicate schema

```json
{
  "match": "all",
  "conditions": [
    { "field": "orders_count", "op": "gte", "value": 5 },
    { "field": "spent", "op": "gte", "value": { "amount": "1000.00", "currency": "PLN" } },
    { "field": "ltv", "op": "gte", "value": "2500.00" },
    { "field": "country", "op": "in", "value": ["PL", "DE"] },
    { "field": "tags", "op": "contains_any", "value": ["wholesale"] },
    { "field": "email_domain", "op": "in", "value": ["acme.com"] },
    { "field": "last_order_at", "op": "within_last_days", "value": 90 },
    { "field": "has_vat_id", "op": "eq", "value": true },
    {
      "group": {
        "match": "any",
        "conditions": [
          { "field": "rfm_segment", "op": "in", "value": ["champions", "loyal"] },
          { "field": "loyalty_tier", "op": "in", "value": ["ltr_…gold"] }
        ]
      }
    }
  ]
}
```

| Field                                                  | Type                                   | Allowed ops                                                                 | Source                                                              |
| ------------------------------------------------------ | -------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `orders_count`                                         | integer                                | eq, neq, gt, gte, lt, lte, between                                          | customer                                                            |
| `spent`                                                | money (currency required)              | gt, gte, lt, lte, between                                                   | `spend_stats[cur].net_spent`                                        |
| `ltv`                                                  | decimal (reporting currency)           | gt, gte, lt, lte, between                                                   | customer                                                            |
| `aov`                                                  | decimal                                | gt, gte, lt, lte, between                                                   | customer                                                            |
| `first_order_at`, `last_order_at`, `created_at`        | timestamp                              | within_last_days, not_within_last_days, before, after, is_null, is_not_null | customer                                                            |
| `country`                                              | char(2)                                | in, not_in                                                                  | default shipping address, else billing, else signup channel default |
| `country_area`, `city`, `postal_code_prefix`           | text                                   | in, not_in, starts_with                                                     | default shipping address                                            |
| `email_domain`                                         | text                                   | in, not_in                                                                  | customer.email                                                      |
| `tags`                                                 | text[]                                 | contains_any, contains_all, contains_none                                   | customer                                                            |
| `has_vat_id`, `is_email_confirmed`, `is_guest_profile` | boolean                                | eq                                                                          | customer                                                            |
| `vat_id_status`                                        | enum                                   | in                                                                          | customer                                                            |
| `company_name`                                         | text                                   | is_null, is_not_null, contains                                              | customer                                                            |
| `locale`                                               | text                                   | in, not_in                                                                  | customer                                                            |
| `signup_channel`                                       | channel id                             | in, not_in                                                                  | customer                                                            |
| `rfm_segment`                                          | enum                                   | in, not_in                                                                  | customer                                                            |
| `returns_count`                                        | integer                                | numeric ops                                                                 | customer                                                            |
| `loyalty_tier`                                         | ltr id                                 | in, not_in                                                                  | F20 `loyalty_member.tier_id`                                        |
| `email_marketing_consent`                              | enum(subscribed, unsubscribed, none)   | eq                                                                          | F19 consent (topic default)                                         |
| `metadata.<key>`                                       | json scalar                            | eq, neq, in, exists, not_exists                                             | customer.metadata                                                   |
| `member_of_group`                                      | cgr id (static groups only; no cycles) | in, not_in                                                                  | customer_group_member                                               |

Validation: max depth 2 (`group` inside top-level only), max 30 conditions total, money currency must be an enabled channel currency, `member_of_group` may not reference rule-based groups (prevents cycles & ordering issues). Errors: `INVALID_RULE` with `field: "rules.conditions[3].op"`.

#### 8.5.2 Evaluation & recompute

```
evaluate(customer, rules) -> bool       # pure function over a CustomerFacts snapshot
facts(customer) = { scalars from customer row, default_address, F20 tier (batch-loaded), F19 consent (batch-loaded), static group ids }

incremental: on customer.created/updated, stats updated, address default changed, tags changed, loyalty.tier_changed, consent change:
  for g in rule_based active groups (cached per env, invalidated on change):
    in_now = evaluate(facts(c), g.rules)
    upsert/delete customer_group_member accordingly (source='rule', rules_version=g.rules_version)
  collect added/removed → emit one customer.group_membership_changed

full recompute(g):   # rules changed / nightly (time-relative conditions) / manual
  g.recompute_status = running
  candidates = SQL-translatable prefilter of g.rules (pushdown of scalar conditions) over customer where status in (active, disabled)
  stream in pages of 1 000: compute evaluate() for each; diff against current members; apply diff in batches of 500
  emit customer.group_membership_changed per changed customer (batched, max 1 per customer per run)
  g.member_count = count; last_recomputed_at = now(); status = idle
```

Time-relative rules (`within_last_days`) are refreshed nightly; incremental evaluation covers event-driven changes. Group membership used during checkout is the materialized table (no on-the-fly evaluation) for determinism with F12/F13 caches (`price_hash` includes group ids).

_(F14.7)_ Implementation: rules are validated and compiled once into one SQL predicate over `customer` (apps/api `customers/group-rules.ts`); the preview, the full recompute and the incremental evaluation of one customer all run it, so they cannot disagree. Incremental evaluation runs after `customer.create`/`update`/`bulk_update`, default address changes, guest profile creation, registration and a stats change (the hook for F18's order events). The full recompute and the expiry of `valid_until` memberships run in the `customers.groups` job (worker, every minute): queued groups, failed groups whose backoff elapsed, and every rule-based group not recomputed for 24 h. Not yet: `loyalty_tier` and `email_marketing_consent` are refused with `INVALID_RULE` (`reason: not_available`) until F20/F19 expose their contracts; `country` falls back to the billing address but not yet to the sign-up channel's country; the `spent` currency is checked for its shape, not against enabled channel currencies; `add_members` by `filter` (F23 bulk) is not built. Membership changes also write `group_joined`/`group_left` timeline entries. The Customer representation carries `groups` (id, name, slug); events of `customer.*` leave it out (`customer.group_membership_changed` announces changes).

### 8.6 Password login

```
token_create_password(email, password, channel, remember_me, ip, ua):
  rate_limit("login:ip:"+ip, 20/min); rate_limit("login:email:"+email, 10/min)
  if !settings.password_login_enabled → METHOD_DISABLED
  c = find customer by email, status in (active, disabled)
  cred = c ? password credential of c : null
  if !cred: dummy_argon2_verify(); → INVALID_CREDENTIALS          # constant-ish time
  if c.login_locked_until > now(): dummy verify; record attempt; → INVALID_CREDENTIALS
  if !verify(cred, password):
       c.failed_login_count += 1
       if c.failed_login_count >= threshold: c.login_locked_until = now() + lock_duration(c); event login_locked; failed_login_count = 0
       → INVALID_CREDENTIALS
  if c.status == disabled → ACCOUNT_DISABLED
  if !c.is_email_confirmed and !settings.allow_login_without_confirmation → EMAIL_NOT_CONFIRMED (and re-send confirmation, rate-limited)
  if cred.password_algo != argon2id or params outdated: rehash
  c.failed_login_count = 0; c.last_login_at = now()
  return issue_session(c, method='password', remember_me, channel, ip, ua)
```

### 8.7 Sessions: issue, validate, revoke

_(Rewritten 2026-12-04; replaces JWT access tokens and rotating refresh tokens. 06 §6.)_

**Session token**: an opaque random value created by Better Auth and returned once, at sign-in, as `SessionToken.token` (§9.5). The storefront sends it with every request (F04 §9.2.1). It carries no claims: the customer, their groups and their status are read server-side on each request, so changes take effect immediately.

```
issue_session(login, method, remember_me, channel, ip, ua, impersonator=null):
  s = new customer_session(kind = impersonator ? impersonation : standard, auth_method=method, ...)
        # the row and its token are created by Better Auth inside the scoped transaction (06 AU-03)
  if impersonator: s.expires_at = s.absolute_expires_at = now()+impersonation_max_minutes
  else:
     ttl = remember_me ? session_ttl_days : session_ttl_without_remember_hours
     s.expires_at = now()+ttl; s.absolute_expires_at = now()+session_absolute_days
  enforce ≤ 50 active sessions (revoke oldest by last_used_at)
  if new device (no session with same ua-family+ip/24 in 90 days) → customer_event signed_in_new_device; emit customer.signed_in {new_device: true}
  else emit customer.signed_in {new_device: false}
  return { token: s.token, expires_at: s.expires_at, absolute_expires_at: s.absolute_expires_at, session_id: s.id, customer }

validate(token):                         # API gateway, every request that carries a customer token
  s = session where token = token and revoked_at is null     # RLS: only this environment's sessions are visible (06 AU-23)
  if !s → CUSTOMER_TOKEN_INVALID
  if now() > s.expires_at or now() > s.absolute_expires_at → revoke(expired); CUSTOMER_TOKEN_INVALID
  c = customer of s; if c.status != active → revoke; ACCOUNT_DISABLED
  if s.kind = standard and now() - s.last_used_at >= 60s:
      s.last_used_at = now(); s.expires_at = min(now()+ttl, s.absolute_expires_at)     # sliding expiry
  return (c, s)
```

**Revocation** (sign-out, password change, disable, staff action) marks the session row. The next request with that token fails; there is no revocation cache and no delay.

### 8.8 Duplicate detection

```
candidates(c):                                    # on demand (customer detail panel) and nightly report (top 1 000 pairs)
  S = {}
  S += customers where email_similarity_key(email) == email_similarity_key(c.email) and id != c.id   (weight 0.9)
       email_similarity_key: lower local part, strip '+tag', for gmail.com/googlemail.com strip dots, map googlemail→gmail
  S += customers where phone == c.phone (weight 0.7)
  S += customers sharing an address_hash with c (weight 0.6)
  S += customers with same lower(first_name,last_name) and same default postal_code (weight 0.5)
  S += customers whose identity email equals c.email (weight 0.8)
  score(pair) = 1 - Π(1 - w_i) over matched signals
  return pairs with score >= 0.6, sorted desc, max 20; exclude status in (merged, erased)
```

### 8.9 Guest profile creation & claim

```
resolve_for_order(email, customer_id?, channel, billing, shipping):
  if customer_id: return customer_id
  e = normalize_email(email)
  c = customer where email = e and status in (active, disabled)
  if c: return c.id                       # orders attach to existing profile (registered or guest) by email
  if !settings.create_guest_profiles: return null
  c = insert customer(email=e, is_guest_profile=true, source=checkout_guest, signup_channel_id=channel,
                      first_name/last_name from billing, phone from billing (if valid))
  add billing & shipping to address book (dedupe by hash) – guest profiles keep the last 5 distinct addresses
  customer_event guest_profile_created; emit customer.created {is_guest_profile: true}
  return c.id
```

Order attaches to an existing **registered** account by email even if the shopper was not signed in (common merchant expectation; Saleor parity). Storefront order history shows such orders only after email confirmation (`is_email_confirmed`).

```
register(email, password?, ...):
  e = normalize_email(email)
  c = customer by email (active|disabled)
  if c and !c.is_guest_profile → EMAIL_ALREADY_REGISTERED    # storefront shows "sign in or reset password"
  if c and c.is_guest_profile:
       # email is unique, so registration always happens ON the guest row (claim flow);
       # guest_claim_mode only controls whether past guest orders become visible (see note below)
       # the account is created on the guest row but stays unusable until email proven
       create the `customer_login` and its password credential linked to the guest row (06 §6.3); is_guest_profile stays true, send email_confirmation
       on confirm_account(token): is_guest_profile=false, is_email_confirmed=true, source unchanged,
            customer_event account_claimed {orders_linked: n}; emit customer.account_claimed
  else: create customer(is_guest_profile=false, source=storefront_signup); create its `customer_login` + password credential;
        if require_email_confirmation: send token (emit customer.confirmation_requested) else is_email_confirmed=false (unverified)
  if auto_assign groups: add memberships (source=signup_default)
  emit customer.created
```

`guest_claim_mode = disabled` means: orders placed as guest are **not** shown in the new account's history (order history filter `sales_order.customer_id = c AND (placed_at >= claimed_at OR claim enabled)`); profile row is still shared (email uniqueness) — documented trade-off.

Passwordless (magic link / OTP / social with verified email) proves ownership immediately ⇒ claim completes at first sign-in.

### 8.10 Anonymous wishlist merge on sign-in

```
on token_create (any method) with input anonymous_wishlist_token t:
  a = wishlist where anonymous_token_hash = sha256(t)
  if !a: return
  d = default wishlist of customer (create if missing, channel = a.channel_id)
  for item in a.items:
     existing = d.item(product_id, variant_id)
     if existing: existing.quantity = max(existing.quantity, item.quantity);
                  existing.added_at = min(...); keep existing.added_price unless null
     else if d.item_count < 500: move item to d
     else: drop (report in response `wishlist_merge.dropped_count`)
  delete a; emit wishlist.merged {from_anonymous: true, items_moved, items_dropped}
```

### 8.11 Price-drop & back-in-stock detection for wishlists

Consumes `variant.price_changed {variant_id, channel_id, old_price, new_price}` and `variant.back_in_stock {variant_id, channel_id}`.

```
on variant.price_changed(v, ch, new_price):
  effective = F13.catalogue_price(v, ch)               # price after catalogue promotions
  items = wishlist_item where (variant_id = v or (variant_id is null and product_id = v.product_id and v is cheapest variant))
          and wishlist.channel_id = ch and wishlist.customer_id not null
  for i in items (batched 1 000):
     ref = min(i.added_price_amount, i.last_price_alert_amount ?? ∞)
     if ref is null: continue
     drop_pct = (ref - effective) / ref * 100
     if drop_pct >= settings.price_drop_threshold_percent
        and (i.last_price_alert_at is null or now() - i.last_price_alert_at >= cooldown_days):
          i.last_price_alert_at = now(); i.last_price_alert_amount = effective
          i.lowest_seen_price_amount = min(i.lowest_seen_price_amount, effective)
          emit wishlist.item_price_dropped { customer_id, wishlist_id, product_id, variant_id, channel_id,
                                             reference_price, new_price: effective, drop_percent }
on variant.back_in_stock(v, ch): emit wishlist.item_back_in_stock for matching items in channel ch
   (cooldown 7 days per item, tracked in wishlist_item.last_back_in_stock_alert_at)
```

F19 consumes these to run journeys (consent-aware); F14 never sends messages.

### 8.12 Verified purchase

```
verify_purchase(author, product_id, order_line_id?):
  lines = order_line ol join sales_order o
          where ol.product_id_snapshot = product_id (F18 order_line stores product id)
            and (o.customer_id = author.customer_id or lower(o.user_email) = author.email)
            and o.status not in (draft, cancelled, expired)
  if order_line_id: lines = lines filter id = order_line_id (must exist else INVALID_ORDER_LINE)
  if settings.verified_requires_fulfillment: lines = lines where ol.quantity_fulfilled > 0
  if settings.verified_excludes_refunded:   lines = lines where ol.quantity_fulfilled - ol.quantity_returned > 0 or ol.quantity_refunded < ol.quantity
  pick most recent line; if none → { verified: false }
  return { verified: true, order_line_id: line.id, variant_id: line.variant_id }
```

### 8.13 Review moderation pipeline

Default `auto_publish_rules`:

```json
{
  "publish_if": {
    "match": "all",
    "conditions": [
      { "field": "is_verified_purchase", "op": "eq", "value": true },
      { "field": "rating", "op": "gte", "value": 4 },
      { "field": "profanity_matched", "op": "eq", "value": false },
      { "field": "spam_score", "op": "lt", "value": 0.5 },
      { "field": "has_media", "op": "eq", "value": false }
    ]
  },
  "always_hold_if_author_flagged": true
}
```

Allowed fields: `is_verified_purchase`, `rating`, `profanity_matched`, `spam_score`, `has_media`, `body_length`, `author_review_count_published`, `is_guest`, `locale`, `source`, `contains_url`. Ops as in §8.5.1.

```
moderate_on_submit(r):
  # 1. normalization
  r.title, r.body = strip_control_chars(nfc(…)); collapse >3 repeated newlines
  r.content_hash = sha256(lower(collapse_ws(r.body ?? '')))
  # 2. profanity
  words = tokenize(unaccent(lower(title+' '+body)), locale)
  dict = builtin_profanity[locale_base] ∪ settings.profanity_custom_words − settings.profanity_allow_words
  matched = { w ∈ words or leetspeak_variants(w) ∈ dict }
  # 3. spam score ∈ [0,1] = 1 − Π(1 − s_i)
  s_i: url_count≥1 → 0.3 (≥3 → 0.7); email/phone pattern in body → 0.4 (also personal_info flag);
       duplicate content_hash among env reviews in 30 days (body length ≥ 20) → 0.8;
       ≥ 3 submissions from same IP in 10 min → 0.5; all-caps ratio > 0.7 and len > 20 → 0.2;
       repeated char run ≥ 8 → 0.2; body length < 3 and rating ∈ {1,5} and !verified → 0.1;
       author created < 10 min ago and !verified → 0.2
  # 4. external moderation (optional sync hook review.moderate, timeout 5 s, fail-safe hold);
  #    not called when step 5 already rejects on the built-in filters
  # 5. decision
  if spam_score >= reject_threshold → rejected (moderation_reason=spam)
  elif matched and profanity_action == reject → rejected (profanity)
  elif external verdict == reject → rejected (external_moderation)
  elif auto_publish_mode == never → pending
  elif matched and profanity_action == hold → pending (profanity)
  elif spam_score >= hold_threshold → pending (spam)
  elif external verdict == hold → pending (external_moderation)
  elif auto_publish_mode == always → published
  elif evaluate(publish_if, facts(r)) → published
  else → pending (moderation_reason = first failing condition mapped: unverified | low_rating_review | other)
  if published and matched and profanity_action == mask: body/title masked (keep original in private_metadata._original for staff)
  r.auto_moderation = { profanity: {matched}, spam_score, signals, external, decision, rules_evaluated }
  media: pending unless review published by rule and settings.auto_approve_media_with_review (implicit: same decision as review when has_media rule allowed)
```

### 8.14 Rating summary

Incremental (in the same transaction as the review transition, `SELECT … FOR UPDATE` on summary row):

```
apply_delta(product_id, old_state, new_state):
  # old_state/new_state ∈ {null (not published), {rating, verified, has_media, has_text}}
  if old_state: review_count -= 1; rating_sum -= old.rating; count_{old.rating} -= 1; verified_count -= old.verified; ...
  if new_state: review_count += 1; rating_sum += new.rating; count_{new.rating} += 1; ...
  rating_average = review_count > 0 ? round_half_up(rating_sum / review_count, 2) : 0
  m = env_mean_rating (cached nightly: Σ rating_sum / Σ review_count over env; default 4.0 when < 50 reviews)
  C = settings.bayesian_prior_weight
  bayesian_average = round((C*m + rating_sum) / (C + review_count), 3)
  updated_at = now()
  after commit: call F07 internal op product.set_rating_cache(product_id, rating_average, review_count)  (F07 coalesces product.updated)
  emit product.rating_summary_updated (throttled 1/product/60 s, last-write-wins payload)
```

Nightly full recompute per environment corrects drift; mismatches are logged as metric `rating_summary_drift`.

**Schema.org fragment** (`product_rating_summary.structured_data(product_id, locale)`), consumed by F07/F21 JSON-LD generation:

```json
{
  "aggregateRating": {
    "@type": "AggregateRating",
    "ratingValue": "4.62",
    "reviewCount": 132,
    "ratingCount": 132,
    "bestRating": "5",
    "worstRating": "1"
  },
  "review": [
    {
      "@type": "Review",
      "author": { "@type": "Person", "name": "Anna K." },
      "datePublished": "2026-10-03",
      "reviewRating": { "@type": "Rating", "ratingValue": "5", "bestRating": "5" },
      "name": "Perfect fit",
      "reviewBody": "…",
      "inLanguage": "pl"
    }
  ]
}
```

Returned only when `structured_data_enabled` and `review_count ≥ structured_data_min_reviews`; `review[]` = up to `structured_data_max_reviews` published reviews in `locale` (fallback any locale) ordered by featured, helpfulness, recency. Merchant-owned / incentivized reviews are excluded from `review[]` (Google guidelines).

### 8.15 Review request scheduling

Consumes `order.fulfillment.delivered` and `order.fulfillment.shipped`/`order.fulfilled` (fallback).

```
on order.fulfillment.delivered(order, fulfillment):
  schedule review_request(order, fulfillment) at delivered_at + request_delay_days (store timezone, 10:00 local)
on order.fulfilled(order) without delivery tracking:
  schedule at fulfilled_at + request_fallback_days_after_fulfilled (cancelled if delivered event arrives → reschedule)

execute review_request(order, fulfillment):
  if !settings.request_enabled or order.status in (cancelled) → stop
  lines = fulfillment lines whose product reviews enabled (product not archived), not gift-card kind, not already reviewed by author,
          not fully returned/refunded; distinct by product; max request_max_products (highest unit price first)
  if lines empty → stop
  token = sign({env, order_id, author: customer_id ?? email, product_ids, incentive: bool from F20 config?, exp: now + request_token_ttl_days})
  emit review.request_due { order_id, order_number, customer_id, email, locale, channel_id,
        products: [{ product_id, variant_id, order_line_id, name, image_asset_id, review_url }], review_token: token }
  ‑ idempotent per (order_id, fulfillment_id) via domain_event dedupe key
```

`review_url` = render F05 `channel.url_templates.review_request` with `{product_slug}`, `{order_token}` (F18 public order token), then append query parameter `review_token=<token>` (proposal: F05 adds a `{review_token}` placeholder, §17).

### 8.16 GDPR export bundle

Every module that holds personal data implements one **personal data section** (`apps/api/src/customers/privacy/personal-data.ts`): a name, `export(subject)`, `erase(subject, run)` and, for orders, `openOrders(subject)`. `app.module.ts` lists them; the order is the order an erasure runs in. A new table with personal data joins the section of its module, or brings a new one.

The subject is `{ customer_id, email }`. The email finds what the person left as a guest (rows without a customer). It is left out when another live customer uses the address by now.

| Section | Module | In the file |
| --- | --- | --- |
| `shipments` | F17 | labels: carrier, tracking number, recipient |
| `downloads` | F07 | digital download links |
| `orders` | F18 | orders, lines, fulfillments, returns, refunds, invoices (data, no PDF) |
| `checkouts` | F15 | carts and checkouts |
| `payments` | F16 | transactions: method, amounts, dates |
| `gift_cards_and_credit` | F13 | gift cards, store credit ledger, voucher and promotion uses |
| `loyalty` | F20 | points ledger, referrals |
| `messages` | F19 | consents, messages sent (no bodies), audiences |
| `back_in_stock` | F10 | notify-me requests |
| `searches` | F22 | searches made signed in |
| `tax_exemptions` | F12 | exemptions |
| `reviews`, `wishlists`, `profile` | F14 | reviews; wishlists; profile, addresses, visible groups, sessions, activity |

```
export(request):
  for s in sections: files = s.export(subject)       # one transaction per section
  zip = README.txt (in the customer's language) + manifest.json {request_id, generated_at, environment, sections:[{name, records, files}]}
        + <section>/<file>.json, and <section>/<file>.csv when the file has records
  store as an F09 private asset; when F09 has checked the file: export_expires_at = now + ttl, status completed,
  emit customer.gdpr_export_completed {download_url (signed, ttl), expires_at}   # only for a customer
  after export_expires_at the file is deleted; the request stays
```

CSV files are UTF-8 with a byte order mark; a text that starts like a formula gets a leading apostrophe. The file may have up to 10 MB (F09's limit for a direct upload); a larger one fails with `file_not_stored`.

F19 sends the download notification (transactional, always sent regardless of marketing consent).

### 8.17 GDPR erasure (anonymization)

```
erase(request):
  # every section in the order of §8.16, each in its own transaction and safe to run again;
  # a failing section stops the run (a later one may remove the email it looks for) and is tried again next minute
  F17: label recipient reduced to country and city; email and phone NULL
  F07: IP of the last download NULL
  F18: the anonymization of F18 §8.19 (`order.anonymize`), also for the guest orders of the email; return comments, pickup names
       and the address an invoice was sent to NULL. Issued invoices stay as they are: retained `accounting`
  F15: checkouts lose customer, contact, addresses, notes and visitor; active ones expire
  F16: transactions lose the payer's IP, risk details, name, email and address; amounts and references stay: retained `accounting`
  F13: gift cards lose owner, recipient, sender and message (balance stays); assigned codes and emails on uses NULL;
       store credit ledger: retained `accounting`
  F20: emails of referred friends NULL, invitations deleted, chosen referral codes replaced, ledger notes NULL; points ledger: retained `accounting`
  F19: messages, events, visitor links, audiences and what automations remembered go; consents: retained `consent_proof`; suppression entry (hash)
  F10: notify-me requests deleted
  F22: BR-F22-049
  F12: note of an exemption NULL; the exemption stays: retained `accounting`
  F14 reviews: author_name = 'Anonymous', email, location, IP, user agent, customer NULL, author_erased = true; the text stays unless
       `erase_review_content` → title/body NULL, status rejected, summary recounted; votes and reports deleted
  F14 wishlists: deleted
  F14 profile, last: email = 'erased-' + random + '@invalid.invalid'; names, phone, birth date, gender, company, VAT id, note, tags,
       metadata, external_reference NULL or empty; addresses, logins, sessions, tokens, notes, group memberships deleted;
       customer_event.data without {email, previous_email, new_email, ip, phone, name}, ip_address NULL;
       status = erased, erased_at = now()
  F02: audit_log_entry untouched (legitimate interest; contains customer ids only)
  # then
  pending exports of the person are cancelled and their files deleted (E17)
  subject_email = NULL, subject_email_hash = sha256(lower email) on all requests of the person → proof
  emit customer.erased {customer_id, request_id} (no PII)
```

### 8.18 Customer merge

```
merge(source_id, target_id, options{ keep_profile_fields_from: target|source per field, reason }):
  preconditions: source != target; both status in (active, disabled); not erased; caller has customers:write + customers:merge
  lock both rows (ordered by id to avoid deadlock)
  # profile fields: target keeps its values; for each field where target is NULL and source not NULL → copy (unless option says otherwise)
  # email: target keeps email; source email recorded in target.private_metadata._merged_emails[] (for login hint) — NOT a login alias in v1
  addresses: move source addresses to target, skip duplicates by address_hash; defaults: keep target's, else source's
  credentials: if target has no password and source has → move password; passkeys → move all (≤ 10, overflow dropped with warning)
  identities: move unless target already has one for same provider_key → conflict: keep target's, drop source's (reported)
  sessions: revoke all source sessions (reason merged)
  tokens: invalidate all source tokens
  groups: static memberships union (source='merge'); rule memberships recomputed after
  notes: move; events: stay on source; target gets a `merged_from` event; timeline view of target
         includes events of customers merged into it (query by customer_id IN (target, merged sources))
  wishlists: source default list items merged into target default (§8.10 rules); other lists moved (rename on name clash "Name (2)");
             overflow beyond max wishlists → merged into default
  reviews: for each product reviewed by both: keep one by priority (published > pending > rejected; then verified; then most recent);
           the other soft-deleted with moderation_note 'merged duplicate'; summary adjusted; all others re-pointed to target
  review votes/reports: re-point; duplicates (same review) dropped
  source.status = merged; merged_into_customer_id = target; deleted_at = now()
  customer_event merged_into (source) / merged_from (target); audit
  emit customer.merged { source_customer_id, target_customer_id, moved: {addresses, wishlists, reviews, …} }
  # other modules react to customer.merged (at-least-once, idempotent, keyed by source id):
  F18 orders & draft orders re-pointed; F15 active checkouts re-pointed (if both have active checkout in same channel: cart merge rules F15)
  F13 store credit: transfer per currency via ledger entries (merge_out/merge_in); gift cards issued_to re-pointed; voucher redemptions re-pointed
  F20 loyalty: transfer balance & lots (keeping expiry dates), lifetime points summed, tier = recomputed (max of both until recompute)
  F19 consents: per (channel, topic) keep the most recent explicit decision; unsubscribed beats subscribed when timestamps equal; tracked events & visitors re-pointed
  F16 saved payment methods re-pointed (PSP customer refs kept as-is per gateway; duplicates by fingerprint removed)
  recompute_stats(target)
```

Merges are irreversible (support can't "unmerge"); dashboard requires typed confirmation.

### 8.19 Impersonation

```
impersonate(customer_id, reason, channel_id) by staff u:
  check permissions/settings (BR-F14-30)
  s = issue_session(c, method=impersonation, impersonator=u, channel=channel_id)
  url = (channel.storefront_base_url ?? store_settings.storefront_url) + settings.impersonation_path + '#token=' + s.token   # fragment: not sent to servers/logs
  customer_event impersonation_started {user_id, reason, expires_at}; audit
  emit customer.impersonation_started
  return { token: s.token, expires_at, storefront_url: url }
```

Storefront reads the `customer.me.impersonation` object and must render a non-dismissable banner "You are viewing as <customer> — staff: <name> — ends at hh:mm [End session]". F25 dashboard shows "Active impersonations" on the customer page with an End button.

---

## 9. API

Conventions per 01 §11: cursor pagination, `expected_version`, `Idempotency-Key`, error shape. IDs are prefixed. All list ops accept `search`, `filter`, `sort`, `first/after`. MCP tool names = op names with `_`.

### 9.1 Shared types

**Customer (Admin representation)**

```json
{
  "id": "cus_3x9K2m",
  "email": "anna.kowalska@example.com",
  "is_email_confirmed": true,
  "first_name": "Anna",
  "last_name": "Kowalska",
  "phone": "+48601234567",
  "is_phone_confirmed": false,
  "locale": "pl-PL",
  "birth_date": null,
  "gender": null,
  "status": "active",
  "is_guest_profile": false,
  "source": "storefront_signup",
  "signup_channel": { "id": "chn_PL", "name": "PL – PLN" },
  "default_billing_address": { "id": "adr_…", "...": "Address VO" },
  "default_shipping_address": { "id": "adr_…" },
  "company_name": null,
  "vat_id": null,
  "vat_id_status": "unvalidated",
  "tax_exemption": null,
  "note": "VIP – handle with care",
  "tags": ["vip", "influencer"],
  "groups": [{ "id": "cgr_vip", "name": "VIP", "slug": "vip" }],
  "external_reference": "CRM-10442",
  "sign_in_methods": { "password": true, "passkeys": 1, "identities": ["google"] },
  "last_login_at": "2026-11-30T19:22:00Z",
  "stats": {
    "orders_count": 7,
    "ltv": { "amount": "4192.50", "currency": "PLN" },
    "aov": { "amount": "598.93", "currency": "PLN" },
    "spend_by_currency": [
      {
        "currency": "PLN",
        "orders_count": 7,
        "total_spent": "4312.50",
        "refunded": "120.00",
        "net_spent": "4192.50",
        "aov": "598.93"
      }
    ],
    "first_order_at": "2024-02-11T10:00:00Z",
    "last_order_at": "2026-11-20T10:01:00Z",
    "returns_count": 1,
    "rfm": { "recency": 5, "frequency": 4, "monetary": 4, "segment": "champions" },
    "refreshed_at": "2026-12-02T02:04:00Z"
  },
  "merged_into": null,
  "metadata": {},
  "private_metadata": {},
  "created_at": "2024-02-11T09:40:00Z",
  "updated_at": "2026-12-01T08:00:00Z",
  "version": 14
}
```

`tax_exemption` is resolved from F12 `tax_exemption` (`{ id, countries, valid_until }` or null). Storefront representation omits `note`, `tags`, `private_metadata`, `external_reference`, `stats` (except `orders_count`), `source`, `vat_id_status` detail, `groups` not `is_storefront_visible`.

### 9.2 Admin API — customers

| Operation                         | Input (key fields)                                                                                                                                                                                                                                                           | Output                                                  | Permission                                         | Events                                                                            | Errors                                                                            |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `customer.list`                   | filter (§9.2.1), sort (`email`, `name`, `created_at`, `last_order_at`, `orders_count`, `ltv`, `last_login_at`), search (email, name, phone, company, external_reference, order number → customer)                                                                            | page of Customer                                        | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.get`                    | `id` or `email` or `ext:<ref>`                                                                                                                                                                                                                                               | Customer (+ `merged_into` redirect hint when merged)    | `customers:read`                                   | —                                                                                 | NOT_FOUND                                                                         |
| `customer.create`                 | email*, first/last name, phone, locale, birth_date, gender, company_name, vat_id, note, tags, addresses[] (≤ 10, with `set_default_billing/shipping`), group_ids (static), `send_set_password_email` (bool), `channel_id` (for email branding), external_reference, metadata | Customer                                                | `customers:write`                                  | `customer.created`, (`customer.set_password_requested`)                           | UNIQUE(email), INVALID_EMAIL, INVALID_PHONE, INVALID_ADDRESS, GROUP_IS_RULE_BASED |
| `customer.update`                 | id, any profile field, `expected_version`                                                                                                                                                                                                                                    | Customer                                                | `customers:write`                                  | `customer.updated` (+changes), `customer.email_changed` if email changed by staff | UNIQUE, CONFLICT, STATE_TRANSITION (non-editable status)                          |
| `customer.bulk_update`            | ids (≤ 100), patch: `add_tags`, `remove_tags`, `locale`, `metadata` merge                                                                                                                                                                                                    | `{ updated, errors[] }`                                 | `customers:write`                                  | `customer.updated` each                                                           | —                                                                                 |
| `customer.disable`                | id, reason                                                                                                                                                                                                                                                                   | Customer                                                | `customers:write`                                  | `customer.updated` (status), `customer.disabled`                                  | STATE_TRANSITION                                                                  |
| `customer.enable`                 | id                                                                                                                                                                                                                                                                           | Customer                                                | `customers:write`                                  | `customer.updated`, `customer.enabled`                                            | STATE_TRANSITION                                                                  |
| `customer.bulk_set_status`        | ids ≤ 100, status (active/disabled), reason                                                                                                                                                                                                                                  | `{updated, errors}`                                     | `customers:write`                                  | per customer                                                                      | —                                                                                 |
| `customer.delete`                 | id, `erase_after_days` (0–90, default settings grace)                                                                                                                                                                                                                        | Customer (status deleted)                               | `customers:delete`                                 | `customer.deleted`                                                                | STATE_TRANSITION                                                                  |
| `customer.restore`                | id                                                                                                                                                                                                                                                                           | Customer                                                | `customers:delete`                                 | `customer.restored`                                                               | STATE_TRANSITION (erasure started)                                                |
| `customer.merge`                  | `source_id`, `target_id`, `field_overrides` {field: "source"}, `reason`, `dry_run` (bool; returns counts & conflicts without changes), `confirm_text` = target email (required unless dry_run)                                                                               | `{ target: Customer, moved: {...}, warnings[] }`        | `customers:write` + `customers:merge`              | `customer.merged`, `customer.updated`                                             | INVALID (same), STATE_TRANSITION, CONFLICT                                        |
| `customer.duplicates`             | id                                                                                                                                                                                                                                                                           | `[{ customer, score, signals[] }]`                      | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.duplicates_report`      | filter min_score                                                                                                                                                                                                                                                             | page of pairs                                           | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.send_password_reset`    | id, channel_id                                                                                                                                                                                                                                                               | `{ accepted }`                                          | `customers:write`                                  | `customer.password_reset_requested`                                               | ACCOUNT_DISABLED, NO_PASSWORD_LOGIN                                               |
| `customer.send_set_password`      | id, channel_id                                                                                                                                                                                                                                                               | `{ accepted }`                                          | `customers:write`                                  | `customer.set_password_requested`                                                 | —                                                                                 |
| `customer.send_confirmation`      | id, channel_id                                                                                                                                                                                                                                                               | `{ accepted }`                                          | `customers:write`                                  | `customer.confirmation_requested`                                                 | ALREADY_CONFIRMED                                                                 |
| `customer.confirm_email_manually` | id, reason                                                                                                                                                                                                                                                                   | Customer                                                | `customers:write`                                  | `customer.account_confirmed`                                                      | —                                                                                 |
| `customer.sessions_list`          | id                                                                                                                                                                                                                                                                           | sessions (device, ip, created, last used, method, kind) | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.sessions_revoke`        | id, session_id? (all if omitted)                                                                                                                                                                                                                                             | `{ revoked }`                                           | `customers:write`                                  | `customer.sessions_revoked`                                                       | —                                                                                 |
| `customer.identity_unlink`        | id, provider_key                                                                                                                                                                                                                                                             | Customer                                                | `customers:write`                                  | `customer.updated`                                                                | LAST_SIGN_IN_METHOD                                                               |
| `customer.passkey_remove`         | id, credential id                                                                                                                                                                                                                                                            | Customer                                                | `customers:write`                                  | `customer.updated`                                                                | LAST_SIGN_IN_METHOD                                                               |
| `customer.unlock`                 | id                                                                                                                                                                                                                                                                           | Customer                                                | `customers:write`                                  | —                                                                                 | —                                                                                 |
| `customer.impersonate`            | id, reason, channel_id                                                                                                                                                                                                                                                       | `{ token, expires_at, storefront_url, session_id }`     | `customers:impersonate`                            | `customer.impersonation_started`                                                  | FEATURE_DISABLED, STATE_TRANSITION, PERMISSION_DENIED                             |
| `customer.impersonation_end`      | session_id                                                                                                                                                                                                                                                                   | `{ ended }`                                             | `customers:impersonate` (own) or `customers:write` | `customer.impersonation_ended`                                                    | NOT_FOUND                                                                         |
| `customer.impersonations_active`  | customer_id?                                                                                                                                                                                                                                                                 | sessions                                                | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.timeline`               | id, filter types[], first/after                                                                                                                                                                                                                                              | page of customer_event (merged sources included)        | `customers:read`                                   | —                                                                                 | —                                                                                 |
| `customer.stats_recompute`        | id                                                                                                                                                                                                                                                                           | Customer                                                | `customers:write`                                  | `customer.stats_updated`                                                          | —                                                                                 |
| `customer.validate_vat_id`        | id                                                                                                                                                                                                                                                                           | Customer (`vat_id_status`)                              | `customers:write`                                  | `customer.updated`                                                                | NO_VAT_ID, DEPENDENCY (no validator)                                              |
| `customer.metadata_update`        | id, metadata / private_metadata patch (keys to set/delete)                                                                                                                                                                                                                   | Customer                                                | `customers:write`                                  | `customer.metadata_updated`                                                       | INVALID (limits)                                                                  |
| `customer.bulk_delete`            | ids ≤ 100                                                                                                                                                                                                                                                                    | `{deleted, errors}`                                     | `customers:delete`                                 | per customer                                                                      | —                                                                                 |

#### 9.2.1 `customer.list` filter

```json
{
  "status": ["active", "disabled"],
  "is_guest_profile": false,
  "has_account": true,
  "is_email_confirmed": true,
  "group_ids": ["cgr_vip"],
  "group_match": "any",
  "segment_id": "seg_…",
  "tags": { "any": ["vip"], "none": ["fraud"] },
  "orders_count": { "gte": 2, "lte": 10 },
  "ltv": { "gte": "1000.00" },
  "spent": { "currency": "PLN", "gte": "500.00" },
  "aov": { "gte": "100.00" },
  "last_order_at": { "gte": "2026-01-01T00:00:00Z", "lte": "2026-06-30T23:59:59Z" },
  "no_order_since_days": 120,
  "first_order_at": { "gte": "2026-01-01T00:00:00Z" },
  "created_at": { "gte": "…" },
  "last_login_at": { "lte": "…" },
  "country": ["PL"],
  "country_area": ["PL-14"],
  "city": "Kraków",
  "marketing_consent": { "channel": "email", "status": "subscribed", "topic_id": null },
  "rfm_segment": ["at_risk", "cannot_lose"],
  "loyalty_tier_ids": ["ltr_gold"],
  "has_vat_id": true,
  "is_tax_exempt": true,
  "signup_channel_ids": ["chn_PL"],
  "locale": ["pl-PL"],
  "metadata": { "crm_status": "lead" },
  "ids": ["cus_…"]
}
```

`segment_id` joins F19 `segment_membership` (current members); `marketing_consent` joins F19 `messaging_consent`; `loyalty_tier_ids` joins F20 `loyalty_member`; `is_tax_exempt` joins F12 `tax_exemption` (active today). Channel-restricted staff (01 §10) see customers that have orders/checkouts in their channels or `signup_channel_id` in their channels.

### 9.3 Admin API — addresses, notes, groups, GDPR, settings

| Operation                                        | Input                                                                                                             | Output                                                       | Permission                                                   | Events                                                          | Errors                                                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `customer.address_list`                          | customer_id                                                                                                       | page of Address (defaults first)                             | `customers:read`                                             | —                                                               | —                                                                                                                                 |
| `customer.address_create`                        | customer_id, Address VO, label, `set_default_billing`, `set_default_shipping`, `skip_validation` (staff)          | Address                                                      | `customers:write`                                            | `customer.address.created`                                      | INVALID_ADDRESS (field-level), ADDRESS_LIMIT_REACHED, UNIQUE (duplicate hash → returns existing with warning `DUPLICATE_ADDRESS`) |
| `customer.address_update`                        | id, fields                                                                                                        | Address                                                      | `customers:write`                                            | `customer.address.updated`                                      | INVALID_ADDRESS                                                                                                                   |
| `customer.address_delete`                        | id                                                                                                                | `{deleted}`                                                  | `customers:write`                                            | `customer.address.deleted`                                      | —                                                                                                                                 |
| `customer.address_set_default`                   | customer_id, address_id, type (billing/shipping)                                                                  | Customer                                                     | `customers:write`                                            | `customer.updated`                                              | NOT_FOUND                                                                                                                         |
| `customer.note_list`                             | customer_id                                                                                                       | page of Note (pinned first, then newest)                     | `customers:read`                                             | —                                                               | —                                                                                                                                 |
| `customer.note_create`                           | customer_id, body, is_pinned, order_id?                                                                           | Note                                                         | `customers:write`                                            | `customer.note.created`                                         | PIN_LIMIT                                                                                                                         |
| `customer.note_update` / `customer.note_delete`  | id, body / pin                                                                                                    | Note                                                         | `customers:write` (own notes) / `customers:delete` (others') | `customer.note.updated/deleted`                                 | —                                                                                                                                 |
| `customer_group.list` / `.get`                   | filter kind, status, search                                                                                       | Group                                                        | `customers:read`                                             | —                                                               | —                                                                                                                                 |
| `customer_group.create`                          | name, slug?, description, kind, rules?, color, auto_assign_on_signup, is_storefront_visible                       | Group                                                        | `customers:write`                                            | `customer_group.created`                                        | UNIQUE, INVALID_RULE                                                                                                              |
| `customer_group.update`                          | id, fields (kind immutable)                                                                                       | Group                                                        | `customers:write`                                            | `customer_group.updated` (+ recompute queued if rules changed)  | INVALID_RULE                                                                                                                      |
| `customer_group.archive` / `.unarchive`          | id                                                                                                                | Group                                                        | `customers:write`                                            | `customer_group.updated`                                        | —                                                                                                                                 |
| `customer_group.delete`                          | id, force                                                                                                         | `{deleted}`                                                  | `customers:delete`                                           | `customer_group.deleted`                                        | DEPENDENCY                                                                                                                        |
| `customer_group.add_members`                     | id, customer_ids ≤ 1 000 (or `filter` → async F23 bulk op), valid_until                                           | `{added, skipped}` or `bulk_operation`                       | `customers:write`                                            | `customer.group_membership_changed`                             | GROUP_IS_RULE_BASED                                                                                                               |
| `customer_group.remove_members`                  | id, customer_ids                                                                                                  | `{removed}`                                                  | `customers:write`                                            | idem                                                            | GROUP_IS_RULE_BASED                                                                                                               |
| `customer_group.members`                         | id, filter (as customer.list)                                                                                     | page of Customer                                             | `customers:read`                                             | —                                                               | —                                                                                                                                 |
| `customer_group.preview_rules`                   | rules                                                                                                             | `{ matching_count, sample: Customer[10] }` (dry run, ≤ 30 s) | `customers:read`                                             | —                                                               | INVALID_RULE, TIMEOUT                                                                                                             |
| `customer_group.recompute`                       | id                                                                                                                | Group (`recompute_status: queued`)                           | `customers:write`                                            | —                                                               | NOT_RULE_BASED                                                                                                                    |
| `gdpr_request.list` / `.get`                     | filter type, status, source, customer_id, dates; search by email                                                                                               | GdprRequest                                                  | `customers:read`                                             | —                                                               | —                                                                                                                                 |
| `gdpr_request.create`                            | type, customer_id or subject_email, legal_basis_note, `immediate` (erasure without grace), `force` (E16), `erase_review_content` | GdprRequest                                                  | export: `customers:export`; erasure: `customers:erase`       | `customer.gdpr_export_requested` / `customer.erasure_requested` | REQUIRED, STATE_TRANSITION (already erased, already requested), ACTIVE_ORDERS                                                                                       |
| `gdpr_request.cancel`                            | id                                                                                                                | GdprRequest                                                  | `customers:erase`                                            | —                                                               | STATE_TRANSITION                                                                                                                  |
| `gdpr_request.reject`                            | id, reason                                                                                                        | GdprRequest                                                  | `customers:erase`                                            | —                                                               | STATE_TRANSITION                                                                                                                  |
| `gdpr_request.retry`                             | id                                                                                                                | GdprRequest                                                  | `customers:erase`                                            | —                                                               | STATE_TRANSITION                                                                                                                  |
| `gdpr_request.download_url`                      | id                                                                                                                | `{ url, expires_at }`                                        | `customers:export`                                           | audit                                                           | EXPIRED                                                                                                                           |
| `customer_account_settings.get` / `.update`      | fields of §5.19; secrets write-only                                                                               | Settings                                                     | `settings:read` / `customers:configure`                      | `customer_account_settings.updated`                             | INVALID_REDIRECT_URL, INVALID (ranges)                                                                                            |
| `customer_account_settings.test_social_provider` | provider_key                                                                                                      | `{ ok, discovery: {...}, error? }`                           | `customers:configure`                                        | —                                                               | —                                                                                                                                 |

#### 9.3.1 Customer types & attribute values (03 C-20)

| Operation                                                                                                           | Input                                                                                                                  | Output                                                                                                                                                                              | Permission            | Events                                       | Errors                                                           |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `customer_type.list`                                                                                                | filter `{ids, slugs, search, has_attribute_id}`, sort `name\|customers_count\|created_at`, pagination                  | page of CustomerType `{id, name, slug, description, is_default, customers_count, attributes[{attribute, sort_order, editable_by_customer, required_at_registration, group_label}]}` | `customers:read`      | —                                            | —                                                                |
| `customer_type.get`                                                                                                 | `id` \| `slug`                                                                                                         | CustomerType                                                                                                                                                                        | `customers:read`      | —                                            | NOT_FOUND                                                        |
| `customer_type.create` / `.update`                                                                                  | name, slug?, description?, is_default?, external_reference?, metadata                                                  | CustomerType                                                                                                                                                                        | `customers:configure` | `customer_type.created` / `.updated`         | UNIQUE, PLAN_LIMIT_EXCEEDED                                      |
| `customer_type.delete`                                                                                              | id, `reassign_to_customer_type_id?`                                                                                    | `{deleted, job_id?}`                                                                                                                                                                | `customers:configure` | `customer_type.deleted`                      | IN_USE, IS_DEFAULT                                               |
| `customer_type.assign_attributes` / `.unassign_attributes` / `.reorder_attributes` / `.update_attribute_assignment` | type id, `[{attribute_id, sort_order?, editable_by_customer?, required_at_registration?, group_label?}]`               | CustomerType + impact `{customers_with_values}` (unassign deletes values; `dry_run` supported)                                                                                      | `customers:configure` | `customer_type.updated`                      | ATTRIBUTE_TYPE_MISMATCH, ALREADY_ASSIGNED                        |
| `customer.create` / `customer.update` / `customer.bulk_update` (extended)                                           | + `customer_type_id`, `attributes: [{attribute: id\|slug, value: <F06 value input>}]`                                  | Customer (+ `attributes`)                                                                                                                                                           | `customers:write`     | `customer.updated` with `changes.attributes` | REQUIRED, INVALID (F06 per-type), ATTRIBUTE_NOT_IN_CUSTOMER_TYPE |
| `customer.list` filter (extended)                                                                                   | `customer_type_ids[]`, `attributes: [{slug, values?\|range?\|boolean?\|date_range?}]` (only `filterable_in_dashboard`) |                                                                                                                                                                                     | `customers:read`      |                                              |                                                                  |

Storefront: `customer.me` adds `customer_type {slug, name}` and `attributes[]` (only `visible_in_storefront`); `customer.me_update` and `customer.register` accept `attributes[]` for `editable_by_customer` assignments (others → `FORBIDDEN_FIELD`).

### 9.4 Admin API — wishlists & reviews

| Operation                          | Input                                                                                                                                                                                                                                | Output                                                          | Permission                           | Events                                                        | Errors                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------- |
| `wishlist.list`                    | filter customer_id, product_id, variant_id, visibility                                                                                                                                                                               | Wishlist (+ items count)                                        | `customers:read`                     | —                                                             | —                                                             |
| `wishlist.get`                     | id                                                                                                                                                                                                                                   | Wishlist with items (+ current price, availability per channel) | `customers:read`                     | —                                                             | —                                                             |
| `wishlist.product_demand`          | filter product/category, channel, date range                                                                                                                                                                                         | `[{ product, variant, wishlists_count, customers_count }]`      | `customers:read`                     | —                                                             | —                                                             |
| `review.list`                      | filter: status[], product_ids, category_ids (with subcategories, through F08 03 C-27), customer_id, rating[], verified, has_media, has_reply, reported (bool), locale[], channel_ids, created_at range, moderation_reason[], source[]; sort: created_at, rating, helpful_count, report_count | page of Review (+ product `{id, name, slug, thumbnail}` and variant `{id, name}` through F07) | `reviews:read`                       | —                                                             | —                                                             |
| `review.get`                       | id                                                                                                                                                                                                                                   | Review (+ auto_moderation, reports, media, reply, `order {id, number}` of a verified purchase through F18, `author_stats {reviews, published}`) | `reviews:read`                       | —                                                             | —                                                             |
| `review.create`                    | product_id, variant_id?, customer_id? or author_name+author_email, rating, title, body, locale, order_line_id?, media asset_ids, status (default published for admin), `source=admin                                                 | import`, `import_mode`                                          | Review                               | `reviews:write`                                               | `review.submitted` (+`review.published`)                      | UNIQUE (one per product per author), INVALID_ORDER_LINE |
| `review.update`                    | id, title/body/rating/locale/author_name/is_featured/is_incentivized                                                                                                                                                                 | Review                                                          | `reviews:write`                      | `review.updated`                                              | —                                                             |
| `review.moderate`                  | id, action: approve\|reject\|unpublish\|reopen, reason (enum), note, `notify_author`                                                                                                                                                 | Review                                                          | `reviews:moderate`                   | `review.published` / `review.rejected` / `review.unpublished` | STATE_TRANSITION                                              |
| `review.bulk_moderate`             | ids ≤ 100, action, reason, note, notify_author                                                                                                                                                                                                    | `{ updated, errors }`                                           | `reviews:moderate`                   | per review                                                    | —                                                             |
| `review.media_moderate`            | review_id, media_id, action approve/reject                                                                                                                                                                                           | Review                                                          | `reviews:moderate`                   | `review.updated`                                              | —                                                             |
| `review.reply_upsert`              | review_id, body, author_display_name, is_public, notify_customer                                                                                                                                                                     | Reply                                                           | `reviews:write`                      | `review.replied`                                              | REVIEW_NOT_PUBLISHED (warning only; reply allowed on pending) |
| `review.reply_delete`              | review_id                                                                                                                                                                                                                            | `{deleted}`                                                     | `reviews:write`                      | `review.updated`                                              | —                                                             |
| `review.delete`                    | id                                                                                                                                                                                                                                   | `{deleted}`                                                     | `reviews:delete`                     | `review.deleted`                                              | —                                                             |
| `review.reports_list`              | filter status, reason, review_id | page of ReviewReport (+ `review {rating, title, excerpt, status, product_name}`) | `reviews:read`                       | —                                                             | —                                                             |
| `review.report_resolve`            | report_id(s), action dismiss\|uphold (uphold ⇒ reject review)                                                                                                                                                                        | ReviewReport[]                                                  | `reviews:moderate`                   | `review.rejected` (uphold)                                    | —                                                             |
| `product_rating_summary.get`       | product_id(s) ≤ 100                                                                                                                                                                                                                  | Summary[]                                                       | `products:read`                      | —                                                             | —                                                             |
| `product_rating_summary.recompute` | product_id or `all`                                                                                                                                                                                                                  | `{queued}`                                                      | `reviews:write`                      | —                                                             | —                                                             |
| `review_settings.get` / `.update`  | §5.20 fields                                                                                                                                                                                                                         | Settings                                                        | `reviews:read` / `reviews:configure` | `review_settings.updated`                                     | INVALID_RULE                                                  |
| `review_settings.preview_auto_publish` | proposed moderation settings (partial), `days` (≤ 90, default 30) | `{days, total, published, pending, rejected, truncated, changed}` (dry run over the newest 5 000 reviews) | `reviews:read` | — | INVALID |

### 9.5 Storefront API — authentication

All storefront ops require a publishable key (F04) bound to the environment; `channel` is required where emails/links are generated (branding, URL). Operations marked 🔒 require a customer access token. Rate limits are per IP and per target (see §14).

| Operation                                                                          | Input                                                                                                                                                                                                                                                                                                                                                                              | Output                                                                                                                            | Notes / Events                                                                    | Errors                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `customer.register`                                                                | email*, password (if password login), first_name, last_name, phone, locale, birth_date, gender, accepts_marketing + `marketing_consent_text` (→ F19 consent capture with `source=signup_form`, 03 C-28; an unticked box changes nothing), `redirect_url` (optional override of the channel `account_confirmation` template; must be allow-listed), channel*, metadata (public, ≤ 20 keys), `anonymous_wishlist_token`, `captcha_token`, `referral_code` (F20 BR-F20-61; kept on `customer_login.pending_referral` until the email is proven) | `{ customer, requires_confirmation: bool, tokens?: SessionToken, referral: applied \| pending_confirmation \| not_applied \| null }` (tokens returned only when login allowed without confirmation; a refused code never stops the registration) | `customer.created`, `customer.confirmation_requested` (contains token, see §10.3) | EMAIL_ALREADY_REGISTERED, PASSWORD_TOO_SHORT, PASSWORD_BREACHED, PASSWORD_SIMILAR_TO_EMAIL, INVALID_EMAIL, INVALID_PHONE, AGE_REQUIREMENT, CAPTCHA_FAILED, INVALID_REDIRECT_URL, METHOD_DISABLED |
| `customer.confirm_account`                                                         | token, `anonymous_wishlist_token`                                                                                                                                                                                                                                                                                                                                                  | `{ customer, tokens: SessionToken }`                                                                                              | `customer.account_confirmed` (+ `customer.account_claimed`)                       | INVALID_TOKEN, TOKEN_EXPIRED                                                                                                                                                                     |
| `customer.resend_confirmation`                                                     | email, channel, redirect_url                                                                                                                                                                                                                                                                                                                                                       | `{ accepted: true }`                                                                                                              | always accepted                                                                   | RATE_LIMITED                                                                                                                                                                                     |
| `customer.token_create`                                                            | email, password, remember_me, channel, `anonymous_wishlist_token`, `checkout_id` (to attach, F15), captcha_token (required after 3 failures from IP)                                                                                                                                                                                                                               | SessionToken + customer (+ `wishlist_merge` summary, + `checkout` attach result)                                                  | `customer.signed_in`                                                              | INVALID_CREDENTIALS, ACCOUNT_DISABLED, EMAIL_NOT_CONFIRMED, PASSWORD_CHANGE_REQUIRED (returns `set_password_token` single-use), CAPTCHA_REQUIRED                                                 |
| `customer.token_verify`                                                            | token                                                                                                                                                                                                                                                                                                                                                                              | `{ valid, customer_id, expires_at, impersonation? }`                                                                              | for storefront servers (06 AU-22)                                                 | —                                                                                                                                                                                                |
| `customer.token_revoke` 🔒                                                         | `all_sessions` bool                                                                                                                                                                                                                                                                                                                                                                | `{ revoked }`                                                                                                                     | `customer.signed_out`                                                             | —                                                                                                                                                                                                |
| `customer.magic_link_request`                                                      | email, channel, redirect_url, `create_account_if_missing` (respects passwordless_signup_enabled)                                                                                                                                                                                                                                                                                   | `{ accepted: true }`                                                                                                              | `customer.magic_link_requested` (contains token)                                  | METHOD_DISABLED, INVALID_REDIRECT_URL, RATE_LIMITED                                                                                                                                              |
| `customer.magic_link_verify`                                                       | token, remember_me, anonymous_wishlist_token, checkout_id                                                                                                                                                                                                                                                                                                                          | SessionToken + customer (`created: bool`)                                                                                         | `customer.signed_in` (+`customer.created`)                                        | INVALID_TOKEN, TOKEN_EXPIRED, ACCOUNT_DISABLED                                                                                                                                                   |
| `customer.otp_request`                                                             | `email` or `phone`, channel, purpose (`sign_in`\|`verify_phone`\|`verify_email`)                                                                                                                                                                                                                                                                                                   | `{ accepted: true, resend_after_seconds: 60 }`                                                                                    | `customer.otp_requested` (code included, §10.3)                                   | METHOD_DISABLED, RATE_LIMITED, INVALID_PHONE                                                                                                                                                     |
| `customer.otp_verify`                                                              | email/phone, code, purpose, remember_me, anonymous_wishlist_token, checkout_id                                                                                                                                                                                                                                                                                                     | SessionToken (sign_in) or customer (verify)                                                                                       | `customer.signed_in`                                                              | INVALID_CODE (with `attempts_left`), CODE_EXPIRED, TOO_MANY_ATTEMPTS                                                                                                                             |
| `customer.social_auth_url`                                                         | provider_key, redirect_uri (allow-listed), channel, `state` (client-provided opaque ≤ 512), `code_challenge` (PKCE S256, from storefront)                                                                                                                                                                                                                                          | `{ authorization_url, state }`                                                                                                    | server stores nothing; state signed (10 min)                                      | PROVIDER_DISABLED, INVALID_REDIRECT_URL                                                                                                                                                          |
| `customer.social_auth_callback`                                                    | provider_key, code, state, redirect_uri, code_verifier, remember_me, anonymous_wishlist_token, checkout_id, `apple_user` (first-login name JSON)                                                                                                                                                                                                                                   | SessionToken + customer (`created`, `linked`)                                                                                     | `customer.signed_in` (+`customer.created` / `customer.identity_linked`)           | INVALID_STATE, PROVIDER_ERROR, ACCOUNT_EXISTS_LINK_REQUIRED (with `link_token` valid 10 min), EMAIL_NOT_PROVIDED                                                                                 |
| `customer.identity_link` 🔒                                                        | provider_key, code, state, redirect_uri, code_verifier **or** `link_token`                                                                                                                                                                                                                                                                                                         | customer                                                                                                                          | `customer.identity_linked`                                                        | IDENTITY_IN_USE, REAUTH_REQUIRED                                                                                                                                                                 |
| `customer.identity_unlink` 🔒                                                      | provider_key                                                                                                                                                                                                                                                                                                                                                                       | customer                                                                                                                          | `customer.updated`                                                                | LAST_SIGN_IN_METHOD                                                                                                                                                                              |
| `customer.passkey_registration_options` 🔒                                         | rp_id                                                                                                                                                                                                                                                                                                                                                                              | WebAuthn `PublicKeyCredentialCreationOptions` (challenge valid 5 min)                                                             | —                                                                                 | REAUTH_REQUIRED, METHOD_DISABLED                                                                                                                                                                 |
| `customer.passkey_register` 🔒                                                     | attestation response JSON, name                                                                                                                                                                                                                                                                                                                                                    | `{ passkey: {id, name, created_at} }`                                                                                             | `customer.passkey_added`                                                          | INVALID_ATTESTATION, PASSKEY_LIMIT                                                                                                                                                               |
| `customer.passkey_authentication_options`                                          | rp_id, email? (for allowCredentials)                                                                                                                                                                                                                                                                                                                                               | `PublicKeyCredentialRequestOptions`                                                                                               | discoverable credentials when email omitted                                       | METHOD_DISABLED                                                                                                                                                                                  |
| `customer.passkey_authenticate`                                                    | assertion response JSON, remember_me, anonymous_wishlist_token, checkout_id                                                                                                                                                                                                                                                                                                        | SessionToken + customer                                                                                                           | `customer.signed_in`                                                              | INVALID_ASSERTION, PASSKEY_CLONED                                                                                                                                                                |
| `customer.passkey_list` / `customer.passkey_rename` / `customer.passkey_delete` 🔒 | id, name                                                                                                                                                                                                                                                                                                                                                                           | passkeys                                                                                                                          | `customer.updated`                                                                | LAST_SIGN_IN_METHOD                                                                                                                                                                              |
| `customer.password_reset_request`                                                  | email, channel, redirect_url                                                                                                                                                                                                                                                                                                                                                       | `{ accepted: true }`                                                                                                              | `customer.password_reset_requested` (token)                                       | INVALID_REDIRECT_URL, RATE_LIMITED                                                                                                                                                               |
| `customer.password_reset_confirm`                                                  | token, new_password                                                                                                                                                                                                                                                                                                                                                                | SessionToken + customer                                                                                                           | `customer.password_reset`; all sessions revoked first                             | INVALID_TOKEN, TOKEN_EXPIRED, PASSWORD_*                                                                                                                                                         |
| `customer.password_set`                                                            | token (set_password kind), password                                                                                                                                                                                                                                                                                                                                                | SessionToken                                                                                                                      | `customer.password_set` (claims guest profile; confirms email)                    | INVALID_TOKEN                                                                                                                                                                                    |
| `customer.password_change` 🔒                                                      | old_password (or recent auth ≤ 10 min for accounts without password), new_password                                                                                                                                                                                                                                                                                                 | SessionToken (new session; others revoked)                                                                                        | `customer.password_changed`                                                       | INVALID_CREDENTIALS, PASSWORD_*                                                                                                                                                                  |
| `customer.email_change_request` 🔒                                                 | new_email, password (or recent auth), redirect_url, channel                                                                                                                                                                                                                                                                                                                        | `{ accepted: true }`                                                                                                              | `customer.email_change_requested` (token to new email)                            | EMAIL_ALREADY_REGISTERED (see note below), INVALID_EMAIL, REAUTH_REQUIRED                                                                                                                        |
| `customer.email_change_confirm`                                                    | token                                                                                                                                                                                                                                                                                                                                                                              | customer + SessionToken                                                                                                           | `customer.email_changed` (+ `previous_email` notification)                        | INVALID_TOKEN, UNIQUE                                                                                                                                                                            |
| `customer.deletion_request` 🔒                                                     | redirect_url, channel, password or recent auth                                                                                                                                                                                                                                                                                                                                     | `{ accepted: true }`                                                                                                              | `customer.deletion_requested` (token)                                             | REAUTH_REQUIRED                                                                                                                                                                                  |
| `customer.deletion_confirm`                                                        | token                                                                                                                                                                                                                                                                                                                                                                              | `{ deleted: true, erasure_scheduled_for }`                                                                                        | `customer.deleted`, `customer.erasure_requested`                                  | INVALID_TOKEN                                                                                                                                                                                    |

**SessionToken** _(amended, 06 §6; was `TokenPair`)_

```json
{
  "token": "Q2xJ3…",
  "expires_at": "2027-01-01T10:15:00Z",
  "absolute_expires_at": "2027-03-02T10:15:00Z",
  "session_id": "…"
}
```

Storefront clients send the token with each request, alongside the publishable key, in the header F04 §9.2.1 defines. Recommended storage: an httpOnly secure cookie set by the merchant's storefront server (BFF), never localStorage.

> Email-change enumeration note: because the requester is authenticated and must re-authenticate, `customer.email_change_request` returns `EMAIL_ALREADY_REGISTERED` explicitly when the new email is taken.

### 9.6 Storefront API — account

| Operation                                                                       | Input                                                                                                                                                    | Output                                                                                                                                                                                                                         | Events                           | Errors                                             |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | -------------------------------------------------- |
| `customer.me` 🔒                                                                | `locale`                                                                                                                                                 | Customer (storefront shape) + `impersonation: { staff_name, expires_at } \| null`, `groups` (visible), `loyalty` pointer `{ member_id, points_balance, tier } \| null` (F20), `store_credit` balances (F13), `sign_in_methods` | —                                | UNAUTHENTICATED                                    |
| `customer.me_update` 🔒                                                         | first/last name, phone (unconfirmed after change), locale, birth_date, gender, company_name, vat_id, metadata (public, allow-listed keys from settings?) | Customer                                                                                                                                                                                                                       | `customer.updated`               | INVALID_PHONE, INVALID_VAT_ID                      |
| `customer.address_list` / `_create` / `_update` / `_delete` / `_set_default` 🔒 | as admin, minus `skip_validation`                                                                                                                        | Address(es)                                                                                                                                                                                                                    | `customer.address.*`             | INVALID_ADDRESS, ADDRESS_LIMIT_REACHED             |
| `customer.orders_list` 🔒                                                       | channel?, status filter, first/after                                                                                                                     | page of order summaries (F18 storefront order shape)                                                                                                                                                                           | —                                | —                                                  |
| `customer.order_get` 🔒                                                         | order id or number                                                                                                                                       | Order (F18 storefront shape incl. fulfillments, tracking, invoices download URLs, return eligibility); served by F18 `order.get_mine` (F18.16)                                                                                 | —                                | NOT_FOUND                                          |
| `customer.returns_list` 🔒                                                      |                                                                                                                                                          | F18 return summaries                                                                                                                                                                                                           | —                                | —                                                  |
| `customer.checkouts_list` 🔒                                                    | channel                                                                                                                                                  | active checkouts (F15)                                                                                                                                                                                                         | —                                | —                                                  |
| `customer.reviews_list` 🔒                                                      | status (own)                                                                                                                                             | own reviews incl. pending/rejected with reason                                                                                                                                                                                 | —                                | —                                                  |
| `customer.reviewable_products` 🔒                                               | first/after                                                                                                                                              | `[{ product, variant, order_line_id, ordered_at, review_id? }]` from verified purchases                                                                                                                                        | —                                | —                                                  |
| `customer.gdpr_export_get` 🔒 | | `{ export }`: the newest export of the shopper, or null | — | IMPERSONATION_FORBIDDEN |
| `customer.gdpr_export_request` 🔒                                               |                                                                                                                                                          | `{ id, status, requested_at, completed_at, is_downloadable, expires_at }`                                                                                                                                                                                                   | `customer.gdpr_export_requested` | RATE_LIMITED (1 per 24 h), IMPERSONATION_FORBIDDEN |
| `customer.gdpr_export_download` 🔒                                              | request id                                                                                                                                               | `{ url, expires_at }`                                                                                                                                                                                                          | —                                | EXPIRED                                            |
| `customer.consents_get` / `customer.consents_update` 🔒                         | channel/topic decisions                                                                                                                                  | delegated to F19 preference ops                                                                                                                                                                                                | F19 events                       | —                                                  |
| `customer.sessions_list` / `customer.session_revoke` 🔒                         | session id                                                                                                                                               | sessions (current flagged)                                                                                                                                                                                                     | `customer.signed_out`            | IMPERSONATION_FORBIDDEN                            |

_(F14.5)_ Built: `customer.me` (GET `/customer/me`; `groups` are the visible ones as `{slug, name}`, `sign_in_methods` has `password` only until F14.4, `impersonation` is `{expires_at}` until F14.8 adds the staff name; `loyalty` and `store_credit` wait for F20/F13), `customer.me_update`, the address book as `storefront_customer.address_list/_create/_update/_delete/_set_default` (the admin operations own the `customer.address_*` names), `customer.orders_list` (over the F18 read port; until F18 a summary is `{id, currency, total, refunded, placed_at}`), `storefront_customer.sessions_list` / `storefront_customer.session_revoke` (`customer.sessions_list` is the staff operation), and `customer.deletion_request` / `customer.deletion_confirm` (§9.5). Deletion confirmation sets `status = deleted`, `deleted_at` and `erasure_scheduled_for = now + account_deletion_grace_days`, revokes every session and emits `customer.deleted`; the `gdpr_request` row, `customer.erasure_requested` and the open-orders rule (E16) arrive with the GDPR slice. The deletion link is `redirect_url`, else the channel base URL + `account_deletion_path`, with `?token=`. Not yet: `order_get`, `returns_list` (F18), `checkouts_list` (F15), `reviews_list`/`reviewable_products` (F14.13), GDPR export and consents (F14.12, F19).

### 9.7 Storefront API — wishlists

Anonymous access: `X-Wishlist-Token: <anonymous token>` header (returned once from `wishlist.create_anonymous`/first add).

| Operation                                | Input                                                                                | Output                                                                                                                                | Events                                                 | Errors                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| `wishlist.list` 🔒                       | channel                                                                              | Wishlist[] (with item counts)                                                                                                         | —                                                      | —                                                                           |
| `wishlist.get` 🔒/anon                   | id (own)                                                                             | Wishlist + items with live `price`, `added_price`, `price_dropped` bool, `is_available`, `in_stock`, product/variant storefront shape | —                                                      | NOT_FOUND                                                                   |
| `wishlist.create` 🔒                     | name, description, visibility, channel                                               | Wishlist                                                                                                                              | `wishlist.created`                                     | WISHLIST_LIMIT, UNIQUE (name per customer)                                  |
| `wishlist.create_anonymous`              | channel                                                                              | `{ wishlist, anonymous_token }`                                                                                                       | `wishlist.created`                                     | RATE_LIMITED                                                                |
| `wishlist.update` 🔒/anon                | id, name, description, visibility (anon: private only)                               | Wishlist (+ share_url when link)                                                                                                      | `wishlist.updated` (+`wishlist.shared` on first share) | —                                                                           |
| `wishlist.delete` 🔒/anon                | id (default list can be deleted; next add recreates)                                 | `{deleted}`                                                                                                                           | `wishlist.deleted`                                     | —                                                                           |
| `wishlist.item_add` 🔒/anon              | wishlist_id? (default if omitted), product_id, variant_id?, quantity, note, metadata | Wishlist                                                                                                                              | `wishlist.item_added`                                  | PRODUCT_NOT_AVAILABLE (not visible in channel), ITEM_LIMIT, INVALID_VARIANT |
| `wishlist.item_update`                   | wishlist_id, item_id, quantity, note, variant_id                                     | Wishlist                                                                                                                              | `wishlist.updated`                                     | —                                                                           |
| `wishlist.item_remove`                   | wishlist_id, item_id or (product_id, variant_id)                                     | Wishlist                                                                                                                              | `wishlist.item_removed`                                | —                                                                           |
| `wishlist.item_move` 🔒                  | from, to, item_ids                                                                   | both                                                                                                                                  | `wishlist.updated`                                     | ITEM_LIMIT                                                                  |
| `wishlist.items_add_to_checkout` 🔒/anon | wishlist_id, item_ids (variant required or default variant), checkout_id?            | F15 Checkout                                                                                                                          | F15 `checkout.updated`                                 | VARIANT_REQUIRED, F15 errors                                                |
| `wishlist.get_shared`                    | share_token, channel, locale                                                         | Wishlist (read-only: name, description, owner first name, items)                                                                      | —                                                      | NOT_FOUND (also when private)                                               |
| `wishlist.copy_shared` 🔒                | share_token, name                                                                    | Wishlist (copy into own lists)                                                                                                        | `wishlist.created`                                     | WISHLIST_LIMIT                                                              |
| `wishlist.rotate_share_token` 🔒         | id                                                                                   | Wishlist                                                                                                                              | `wishlist.updated`                                     | —                                                                           |

### 9.8 Storefront API — reviews

| Operation                                             | Input                                                                                                                                                                                                                    | Output                                                                                                 | Events                                    | Errors                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `review.list_for_product`                             | product_id or slug, channel, locale filter (`only_locale` bool), rating filter, verified_only, with_media_only, sort (`most_helpful` default, `newest`, `highest`, `lowest`, `featured`), first/after                    | page of public Review + `summary` (count, average, histogram, verified_count)                          | —                                         | NOT_FOUND                                                                                                                                                    |
| `review.get_summary`                                  | product_ids ≤ 100                                                                                                                                                                                                        | Summary[]                                                                                              | —                                         | —                                                                                                                                                            |
| `review.submit` 🔒 or guest (email) or `review_token` | product_id, variant_id?, rating*, title, body, locale, author_name (≤ 100, default per display format), author_location, media_upload_ids[] (from `review.media_upload_create`), order_line_id? , captcha_token (guests) | `{ review (own view), status, message_key }` (`message_key`: `published` \| `pending_moderation`)      | `review.submitted` (+ `review.published`) | FEATURE_DISABLED, ALREADY_REVIEWED, NOT_VERIFIED_PURCHASER, GUEST_REVIEWS_DISABLED, INVALID_TOKEN, BODY_TOO_SHORT, MEDIA_LIMIT, CAPTCHA_FAILED, RATE_LIMITED |
| `storefront_review.update` 🔒                         | id (own), rating/title/body/media                                                                                                                                                                                        | Review                                                                                                 | `review.updated` (re-moderation)          | EDIT_WINDOW_CLOSED, EDIT_DISABLED                                                                                                                            |
| `storefront_review.delete` 🔒                         | id (own)                                                                                                                                                                                                                 | `{deleted}`                                                                                            | `review.deleted`                          | —                                                                                                                                                            |
| `review.media_upload_create` 🔒/guest/token           | kind, filename, content_type, bytes                                                                                                                                                                                      | F09 upload session `{ upload_id, upload_url, fields, expires_at }`                                     | —                                         | MEDIA_TYPE_NOT_ALLOWED, FILE_TOO_LARGE                                                                                                                       |
| `review.vote` 🔒/anon                                 | review_id, value (helpful \| not_helpful \| none to clear)                                                                                                                                                               | `{ helpful_count, not_helpful_count, my_vote }`                                                        | `review.voted` (not webhooked by default) | CANNOT_VOTE_OWN_REVIEW, RATE_LIMITED                                                                                                                         |
| `review.report` 🔒/anon                               | review_id, reason, comment, captcha_token (anon)                                                                                                                                                                         | `{ accepted: true }`                                                                                   | `review.reported`                         | ALREADY_REPORTED, RATE_LIMITED                                                                                                                               |
| `review.token_info`                                   | review_token                                                                                                                                                                                                             | `{ valid, products: [{ product, order_line_id, already_reviewed }], author_name_default, expires_at }` | —                                         | INVALID_TOKEN                                                                                                                                                |

**Public Review shape**

```json
{
  "id": "rev_9QwE",
  "product_id": "prd_3x9K",
  "variant": { "id": "var_…", "name": "Navy / M" },
  "rating": 5,
  "title": "Perfect fit",
  "body": "Great fabric…",
  "locale": "pl",
  "author_name": "Anna K.",
  "author_location": "Kraków, PL",
  "is_verified_purchase": true,
  "is_incentivized": false,
  "is_featured": false,
  "media": [
    {
      "id": "…",
      "kind": "image",
      "url": "https://cdn…/rev/…_800.webp",
      "thumbnail_url": "…",
      "alt_text": null
    }
  ],
  "helpful_count": 12,
  "not_helpful_count": 1,
  "my_vote": null,
  "reply": {
    "body": "Thank you Anna!",
    "author_display_name": "Acme team",
    "published_at": "2026-10-05T09:00:00Z"
  },
  "published_at": "2026-10-03T12:00:00Z",
  "edited_at": null
}
```

### 9.9 MCP specifics

- All Admin ops above are tools (`customer_list`, `customer_merge`, `review_bulk_moderate`, …).
- `destructiveHint: true`: `customer_delete`, `customer_bulk_delete`, `customer_merge`, `gdpr_request_create` (erasure), `customer_group_delete`, `review_delete`, `customer_sessions_revoke`, `customer_disable`.
- `readOnlyHint: true`: all `*_list`, `*_get`, `customer_duplicates*`, `customer_timeline`, `customer_group_preview_rules`, `wishlist_product_demand`.
- `customer_impersonate` is **not exposed** via MCP (requires an interactive dashboard user; MCP returns `PERMISSION_DENIED` with `details.reason = "interactive_only"`).
- PII minimization: MCP customer tools default to `include_pii: false`, returning masked email/phone (`a***a@example.com`, `+48 *** *** 567`) and no street lines. Passing `include_pii: true` returns full values to principals holding `customers:read` (same visibility as the dashboard); every opt-in call is flagged in `mcp_tool_call`.
- Composite agentic tools:
  - `customers_find_and_tag` — input: natural filter object (same as `customer.list` filter) + `add_tags[]`; dry-run returns count + sample; execute → F23 bulk operation. Permission `customers:write`.
  - `reviews_triage_summary` — returns pending reviews grouped by suggested action with auto_moderation signals (read-only).
  - `customer_360` — returns profile + last 10 orders (F18) + open checkouts (F15) + loyalty (F20) + store credit (F13) + consents (F19) + last 20 timeline events (read-only; requires each module's read permission; missing permissions → section omitted with `permission_missing`).

### 9.10 Sync extension points (registered in F04)

| Name                             | When                                                                                             | Request payload                                                                                                       | Response                                                                                                 | Timeout / fallback                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `customer.validate_registration` | before `customer.register` commits (and social signup)                                           | `{ email, first_name, last_name, phone, metadata, channel_id, ip }`                                                   | `{ allow: bool, error?: { code, message, field } , metadata_patch?: {} }`                                | 5 s; **fail-open** (allow) — app may block disposable domains, B2B allow-lists |
| `review.moderate`                | after built-in filters when `external_moderation_enabled`                                        | `{ review: { id, product_id, rating, title, body, locale, media: [{url (signed, 10 min), kind}] }, auto_moderation }` | `{ verdict: publish\|hold\|reject, reason?: enum, scores?: {} }`                                         | 5 s; **fail-safe hold** (pending)                                              |
| `customer.authenticate_external` | `customer.token_create` with `provider_key` of type `external` (ERP/B2B portal login) — optional | `{ email, password, channel_id }`                                                                                     | `{ authenticated: bool, customer: { email, first_name, last_name, external_reference, group_slugs[] } }` | 10 s; fail-closed (`PROVIDER_ERROR`)                                           |

---

## 10. Events

### 10.1 Emitted

All events use the 01 §9 envelope; `data` = resource snapshot (Admin shape without secrets) unless noted. URL fields (`confirm_url`, `reset_url`, `set_password_url`, `magic_link_url`) are rendered from F05 `channel.url_templates` for the event's `channel_id` and `locale` (or the validated per-request `redirect_url` override with `token`/`email` query parameters appended). `customer.*` snapshots exclude `stats` except in `customer.stats_updated`.

| Event                                                                             | Trigger                                                                                                                                                   | `data` notes                                                                                                               | Consumers                                                               |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `customer.created`                                                                | register, guest profile, admin create, import (bulk import emits `customer.imported` summary instead when > 100 rows), social signup, passwordless signup | Customer + `is_guest_profile`, `source`                                                                                    | W A L N                                                                 |
| `customer.updated`                                                                | profile field change (incl. type and attribute values)                                                                                                    | Customer + `changes` (`changes.attributes`, `changes.attributes_removed`)                                                  | W A                                                                     |
| `customer_type.created` / `.updated` / `.deleted`                                 | customer type ops                                                                                                                                         | CustomerType (+ `reassigned_to` on delete)                                                                                 | W                                                                       |
| `customer.deleted`                                                                | soft delete (shopper confirmed / staff)                                                                                                                   | `{ id, email, erasure_scheduled_for }`                                                                                     | W A L N                                                                 |
| `customer.restored`                                                               | restore                                                                                                                                                   | Customer                                                                                                                   | W                                                                       |
| `customer.erased`                                                                 | erasure completed                                                                                                                                         | `{ id, request_id }` (no PII)                                                                                              | W A L N                                                                 |
| `customer.disabled` / `customer.enabled`                                          | status change                                                                                                                                             | `{ id, reason }`                                                                                                           | W A                                                                     |
| `customer.signed_in`                                                              | any successful authentication                                                                                                                             | `{ customer_id, method, channel_id, new_device, impersonation: false }`                                                    | A (+W opt-in)                                                           |
| `customer.signed_out`                                                             | revoke                                                                                                                                                    | `{ customer_id, all_sessions }`                                                                                            | — (internal)                                                            |
| `customer.account_confirmed`                                                      | confirm                                                                                                                                                   | `{ customer_id }`                                                                                                          | W A                                                                     |
| `customer.account_claimed`                                                        | guest profile claimed                                                                                                                                     | `{ customer_id, orders_linked }`                                                                                           | W A L                                                                   |
| `customer.confirmation_requested` 🔑                                              | register / resend / staff                                                                                                                                 | `{ customer_id, email, token, confirm_url, channel_id, locale }`                                                           | F19 (transactional), W (sensitive)                                      |
| `customer.password_reset_requested` 🔑                                            | request / staff send                                                                                                                                      | `{ customer_id, email, token, reset_url, channel_id, locale, requested_by: customer\|staff }`                              | F19, W (sensitive)                                                      |
| `customer.set_password_requested` 🔑                                              | staff create with invite / import                                                                                                                         | `{ customer_id, email, token, set_password_url, channel_id }`                                                              | F19, W                                                                  |
| `customer.magic_link_requested` 🔑                                                | magic link request                                                                                                                                        | `{ customer_id?, email, token, magic_link_url, channel_id, locale, expires_at }`                                           | F19, W                                                                  |
| `customer.otp_requested` 🔑                                                       | OTP request                                                                                                                                               | `{ customer_id?, target, channel: email\|sms, code, purpose, expires_at, locale }`                                         | F19 only (never webhooked)                                              |
| `customer.email_change_requested` 🔑                                              | request                                                                                                                                                   | `{ customer_id, new_email, token, confirm_url }`                                                                           | F19, W                                                                  |
| `customer.email_changed`                                                          | confirm / staff change                                                                                                                                    | `{ customer_id, previous_email, new_email }`                                                                               | F19 (notify old address), W A                                           |
| `customer.password_changed` / `customer.password_reset` / `customer.password_set` |                                                                                                                                                           | `{ customer_id }`                                                                                                          | F19 (security notice), W                                                |
| `customer.deletion_requested` 🔑                                                  | request                                                                                                                                                   | `{ customer_id, token, confirm_url }`                                                                                      | F19, W                                                                  |
| `customer.identity_linked` / `customer.passkey_added`                             |                                                                                                                                                           | `{ customer_id, provider_key \| passkey_name }`                                                                            | F19 (security notice)                                                   |
| `customer.sessions_revoked`                                                       | staff/self revoke all                                                                                                                                     | `{ customer_id, reason, count }`                                                                                           | W                                                                       |
| `customer.merged`                                                                 | merge                                                                                                                                                     | `{ source_customer_id, target_customer_id, moved }`                                                                        | F13 F15 F16 F18 F19 F20 W N                                             |
| `customer.stats_updated`                                                          | stats recompute (throttled)                                                                                                                               | `{ customer_id, orders_count, ltv, aov, last_order_at, rfm }`                                                              | A (segments) N                                                          |
| `customer.group_membership_changed`                                               | add/remove/recompute                                                                                                                                      | `{ customer_id, added_group_ids[], removed_group_ids[], source }`                                                          | A W (F12/F13 cache invalidation)                                        |
| `customer.address.created/updated/deleted`                                        | address ops                                                                                                                                               | Address + `customer_id`                                                                                                    | W                                                                       |
| `customer.note.created/updated/deleted`                                           | notes                                                                                                                                                     | `{ customer_id, note_id, author }` (body included for created/updated)                                                     | — (internal; W opt-in)                                                  |
| `customer.metadata_updated`                                                       | metadata-only change                                                                                                                                      | `{ id, metadata, private_metadata keys changed }`                                                                          | W                                                                       |
| `customer.impersonation_started` / `customer.impersonation_ended`                 |                                                                                                                                                           | `{ customer_id, user_id, reason, expires_at, session_id }`                                                                 | W (security), audit                                                     |
| `customer.gdpr_export_requested` / `customer.gdpr_export_completed` 🔑            |                                                                                                                                                           | completed: `{ customer_id, request_id, download_url, expires_at }`                                                         | F19 (notify), W                                                         |
| `customer.erasure_requested`                                                      |                                                                                                                                                           | `{ customer_id, request_id, scheduled_for }`                                                                               | W                                                                       |
| `customer_group.created/updated/deleted`                                          | group ops                                                                                                                                                 | Group                                                                                                                      | W (F12/F13 caches)                                                      |
| `wishlist.created/updated/deleted/shared/merged`                                  |                                                                                                                                                           | Wishlist summary (no items for created)                                                                                    | A R                                                                     |
| `wishlist.item_added`                                                             |                                                                                                                                                           | `{ wishlist_id, customer_id?, visitor_id?, product_id, variant_id, channel_id, added_price }`                              | A R W                                                                   |
| `wishlist.item_removed`                                                           |                                                                                                                                                           | idem                                                                                                                       | A R W                                                                   |
| `wishlist.item_price_dropped`                                                     | §8.11                                                                                                                                                     | `{ customer_id, wishlist_id, item, product_id, variant_id, channel_id, reference_price, new_price, drop_percent }`         | A                                                                       |
| `wishlist.item_back_in_stock`                                                     | §8.11                                                                                                                                                     | `{ customer_id, wishlist_id, product_id, variant_id, channel_id }`                                                         | A                                                                       |
| `review.submitted`                                                                | submit/create                                                                                                                                             | Review + `auto_moderation.decision`                                                                                        | A L W                                                                   |
| `review.published`                                                                | transition → published                                                                                                                                    | Review + `is_first_publish`, `incentive_eligible` (true when first publication, author is customer, source ≠ admin/import) | A L W S (F07 cache)                                                     |
| `review.unpublished`                                                              | published → pending                                                                                                                                       | `{ id, product_id, reason }`                                                                                               | W S                                                                     |
| `review.rejected`                                                                 | → rejected                                                                                                                                                | `{ id, product_id, reason, notify_author }`                                                                                | A (notify author) W                                                     |
| `review.updated`                                                                  | edits/featuring/media moderation                                                                                                                          | Review + changes                                                                                                           | W                                                                       |
| `review.deleted`                                                                  | soft delete                                                                                                                                               | `{ id, product_id }`                                                                                                       | W S L (reverse incentive per F20 rules)                                 |
| `review.replied`                                                                  | reply upsert (public)                                                                                                                                     | `{ review_id, product_id, customer_id, reply, notify_customer }`                                                           | A (notify) W                                                            |
| `review.reported`                                                                 | report created                                                                                                                                            | `{ review_id, reason, open_report_count }`                                                                                 | W (moderation tools)                                                    |
| `review.request_due`                                                              | §8.15                                                                                                                                                     | see §8.15                                                                                                                  | A (F19 journeys)                                                        |
| `product.rating_summary_updated`                                                  | summary change (throttled)                                                                                                                                | `{ product_id, review_count, rating_average, bayesian_average, histogram }`                                                | S W (F07 cache is updated synchronously via `product.set_rating_cache`) |

🔑 = **sensitive event**: payload contains a one-time secret. Rules: (1) always delivered to the internal F19 consumer; (2) delivered to webhook endpoints only if the subscribing app has `customers:write` and the endpoint explicitly subscribes to the event (never via wildcard); (3) secret fields are stripped when the event is shown in developer logs, the audit trail, or MCP; (4) retained in `domain_event` with secret fields replaced by `"[redacted]"` after delivery (≤ 24 h).

_(F14.3)_ Rule (2) is implemented by the `sensitive` flag of `eventRegistry.define` (`packages/contracts`): webhook fan-out and replay match a sensitive event only to an exact subscription, never to `*` or a `prefix.*` pattern (`subscriptionMatches` in `packages/events`). The event's `requiredPermission` (`customers:write`) is what an app needs to subscribe. Rules (3) and (4), stripping secret fields from developer logs, audit and MCP and redacting them in `domain_event` after delivery, are not built yet; they belong with the event log viewer (F04) and the F19 consumer.

### 10.2 Consumed

| Event                                                                               | Source | Handling                                                                                            |
| ----------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------- |
| `order.created`                                                                     | F18    | Link customer (if missing & email matches), `customer_event order_placed`, debounce stats recompute |
| `order.paid`, `order.refunded`, `order.cancelled`, `order.return.completed`         | F18    | Stats recompute                                                                                     |
| `order.fulfillment.delivered`, `order.fulfilled`                                    | F18    | Schedule review requests (§8.15)                                                                    |
| `variant.price_changed`                                                             | F07    | Wishlist price-drop (§8.11)                                                                         |
| `promotion.started` / `promotion.ended`                                             | F13    | Wishlist price-drop re-evaluation for affected variants (catalogue promotions)                      |
| `variant.back_in_stock`                                                             | F10    | Wishlist back-in-stock alerts                                                                       |
| `loyalty.tier_changed`                                                              | F20    | Incremental group evaluation                                                                        |
| consent change events (`messaging_consent` updates, F19 `customer.consent_changed`) | F19    | Incremental group evaluation (consent conditions)                                                   |
| `product.deleted`                                                                   | F07    | Soft-deleted product: hide reviews (no deletion); hard delete cascades                              |
| `customer.merged`                                                                   | self   | Idempotent cross-checks                                                                             |
| `tax_exemption` changes (F12 `tax_exemption.created/updated/deleted`)               | F12    | Invalidate pricing-context cache                                                                    |

---

## 11. Permissions

| Code                    | Grants                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customers:read`        | List/get customers, addresses, notes, timeline, groups, wishlists, GDPR requests, duplicates                                                                                                              |
| `customers:write`       | Create/update customers, addresses, notes, tags, metadata, static group membership, groups CRUD, send reset/confirmation/set-password emails, revoke sessions, unlock, unlink identities, recompute stats |
| `customers:delete`      | Soft-delete/restore customers, delete other staff's notes, delete groups, bulk delete                                                                                                                     |
| `customers:merge`       | Merge customers (together with `customers:write`)                                                                                                                                                         |
| `customers:impersonate` | Start/end impersonation sessions                                                                                                                                                                          |
| `customers:export`      | Create GDPR export requests, download bundles, F23 customer exports                                                                                                                                       |
| `customers:erase`       | Create/cancel/reject/retry erasure requests; immediate erasure                                                                                                                                            |
| `customers:configure`   | Update `customer_account_settings` (auth methods, social providers, token TTLs, redirect URLs); manage customer types and customer-type attributes (03 C-20)                                              |
| `reviews:read`          | List/get reviews, reports, rating summaries                                                                                                                                                               |
| `reviews:write`         | Create/edit reviews (admin), replies, featuring, recompute summaries                                                                                                                                      |
| `reviews:moderate`      | Approve/reject/unpublish/reopen, bulk moderate, resolve reports, moderate media                                                                                                                           |
| `reviews:delete`        | Delete reviews                                                                                                                                                                                            |
| `reviews:configure`     | Update `review_settings`                                                                                                                                                                                  |

System role defaults (F02 aggregates): **Store admin** all; **Customer support** `customers:read/write`, `customers:impersonate`, `customers:merge`, `reviews:read/moderate`; **Marketing manager** `customers:read`, `customers:export`, `reviews:read/write/moderate`; **Catalog manager** `reviews:read/write/moderate`; **Order manager** `customers:read`; **Read-only** `customers:read`, `reviews:read`. `customers:erase` and `customers:configure` only Store admin by default.

Storefront principals (customer tokens) have implicit "own resource" access only; no permission codes.

---

## 12. Dashboard UI

Navigation (F25): **Customers** (Customers, Groups, GDPR requests), **Reviews** under **Catalog** (Moderation queue, All reviews, Reports), **Settings → Customer accounts**, **Settings → Reviews**. App extension mounts: `customer.list.more_actions`, `customer.detail.more_actions`, `customer.detail.widgets`, `review.detail.more_actions`.

### 12.1 Customers list (`/customers`)

**Header**: title "Customers", count, buttons **Add customer**, **Import** (F23), **Export** (F23, needs `customers:export`), saved views tabs (F25 `saved_view`: "All", "Registered", "Guests", "VIP", "At risk" seeded).

**Search box**: email, name, phone, company, external reference, order number (`#1042` → owning customer). Debounced 250 ms; prefix `@` searches email domain.

**Columns** (configurable, default ✔):

| Column                  | Default | Sortable | Notes                                                                                   |
| ----------------------- | ------- | -------- | --------------------------------------------------------------------------------------- |
| Checkbox                | ✔       |          | bulk selection                                                                          |
| Name                    | ✔       | ✔        | "First Last"; fallback email local part; guest badge `Guest`; disabled badge `Disabled` |
| Email                   | ✔       | ✔        | with ✓ when confirmed                                                                   |
| Location                | ✔       |          | default shipping city, country flag                                                     |
| Orders                  | ✔       | ✔        | `orders_count`                                                                          |
| Total spent (LTV)       | ✔       | ✔        | reporting currency                                                                      |
| AOV                     |         | ✔        |                                                                                         |
| Last order              | ✔       | ✔        | relative date, tooltip absolute (store timezone)                                        |
| Groups                  | ✔       |          | up to 2 badges + "+n"                                                                   |
| Tags                    |         |          | chips                                                                                   |
| RFM segment             |         | ✔        | badge                                                                                   |
| Email consent           |         |          | F19 status icon (subscribed / unsubscribed / none)                                      |
| Loyalty tier            |         |          | F20                                                                                     |
| Phone                   |         |          |                                                                                         |
| Company / VAT ID        |         |          |                                                                                         |
| Created                 |         | ✔        |                                                                                         |
| Last sign-in            |         | ✔        |                                                                                         |
| Signup channel          |         |          |
| Customer type           |         | ✔        |
| _(customer attributes)_ |         |          | one optional column per `customer_type` attribute with `available_in_grid`              |     |

**Filters** (filter bar with "+ Add filter"; each produces a chip; maps 1:1 to §9.2.1): Status; Account type (registered/guest); Email confirmed; Group (multi-select, any/all); Segment (F19 select, single); Tags (any/none); Orders count (range); Total spent (range, reporting currency) / Spent in currency (currency + range); AOV range; Last order (date range presets: 30/90/180/365 days, custom; "No order in last N days"); First order date; Created date; Last sign-in; Marketing consent (channel email/sms + status + topic); Location (country multi-select, region, city text); RFM segment; Loyalty tier; B2B (has VAT ID / company); Tax exempt; Signup channel; Locale; Metadata key/value.

**Sort default**: `created_at desc`.

**Bulk actions** (selection or "select all N matching"): Add to group (static only, modal with group select + optional "valid until"), Remove from group, Add tags, Remove tags, Export selected (F23), Send password reset (≤ 100), Disable (reason modal), Delete (typed confirm "DELETE N"), Merge (enabled only when exactly 2 selected → merge wizard). >100 selected → bulk job via F23 with progress toast.

**Empty states**: no customers at all → illustration, "No customers yet. Customers appear when shoppers register or place orders." + buttons Add customer / Import CSV / Read API docs. Filter no results → "No customers match these filters" + Clear filters.

**Keyboard**: `/` focus search, `j/k` move, `Enter` open, `x` select, `n` new customer. **AI affordance**: "Ask AI" box converting natural language to filters ("customers from Kraków who spent over 1000 zł and haven't ordered since summer") — shows the resulting filter chips for confirmation before applying.

### 12.2 Customer create (`/customers/new`) — drawer form

| Field                      | Editor                                                                                                                          | Validation / message                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Email*                     | email input                                                                                                                     | "Enter a valid email address" · "A customer with this email already exists — [Open]" (link) |
| First name, Last name      | text                                                                                                                            | ≤ 256                                                                                       |
| Phone                      | phone input with country picker (default store country)                                                                         | "Enter a valid phone number for the selected country"                                       |
| Language                   | select (environment locales)                                                                                                    |                                                                                             |
| Company name, VAT ID       | text                                                                                                                            | VAT: "VAT ID format is invalid for <country>"                                               |
| Tags                       | tag input (autocomplete existing tags)                                                                                          | max 50                                                                                      |
| Groups                     | multi-select static groups                                                                                                      |                                                                                             |
| Customer type              | select (default preselected) → renders the type's attributes below (F06 renderer)                                               | per F06 input type; required attributes enforced                                            |
| Note                       | textarea                                                                                                                        | ≤ 2 000                                                                                     |
| Address (optional section) | Address form (country-driven fields, i18n labels: "Voivodeship", "ZIP code") + "Use as default billing/shipping" checkboxes     | field-level errors                                                                          |
| Send account invitation    | checkbox + channel select (for branding/URL)                                                                                    | sends set-password email                                                                    |
| Marketing consent          | checkbox "Customer agreed to receive email marketing" + source note (required when checked) → F19 consent with `source = staff` |                                                                                             |

Save → navigates to detail. Cancel with dirty form → "Discard changes?" confirm.

### 12.3 Customer detail (`/customers/:id`)

**Header**: avatar initials, name, email (copy button), badges (Guest, Disabled, Merged → link to target, Email confirmed, B2B, Tax exempt, RFM segment, loyalty tier), "Customer since …", actions: **Edit**, **Impersonate** (needs permission; disabled with tooltip for guests/disabled), **More** ▾ (Send password reset, Send account invite (guests), Resend confirmation, Confirm email manually, Sign out all sessions, Unlock (when locked), Disable/Enable, Merge with…, Request data export, Erase personal data, Delete, Copy ID, View in API explorer, app extensions).

**Impersonation banner on the page** when active sessions exist: "Anna is being impersonated by Jan (ends 14:32) [End]".

**Layout**: two columns. Left (main) tabs; right sidebar cards.

Right sidebar cards:

1. **Overview stats**: Orders count, LTV, AOV, First/Last order, Returns, Refunded, RFM R/F/M scores with segment; "Stats refreshed 2 h ago ⟳".
2. **Contact**: email, phone (confirmed?), language, birth date, gender (if collected).
   2a. **Customer type & attributes** (03 C-20): type select ("Retail ▾"; changing it shows the BR-F14-64 confirm), then the type's attributes rendered with the F06 attribute field renderer, grouped by `group_label`, inline edit with the page save bar; badge "Editable by customer" on fields the shopper can change. Hidden when no customer types exist (empty state link "Set up customer types").
3. **Default addresses**: billing & shipping cards with "Change" (address picker).
4. **Groups**: badges; "Manage" (static groups multi-select; rule-based shown read-only with "why?" tooltip showing matched conditions).
5. **Tags**: inline tag editor.
6. **Pinned note**: inline textarea (autosave on blur, 2 000 chars counter).
7. **B2B & tax**: company, VAT ID with status pill + "Validate" button, tax exemption pointer (F12): "Exempt in DE, AT until 2027-03-31 [Open exemption]" or "Not tax-exempt [Add exemption]" (deep link to F12 with customer preselected).
8. **Sign-in methods**: Password set? (yes/no, last changed), passkeys (n), linked identities (Google ✓, Apple ✓) with unlink action, lock status.
9. **Marketing consents** (F19, read + "Edit consents" modal requiring source note): email/SMS/push per topic, status, date, source.
10. **Possible duplicates**: up to 3 with score and signals ("same phone", "similar email") → "Review & merge".
11. **Metadata** (public/private key-value editor, collapsed).

Main tabs:

| Tab                           | Content                                                                                                                                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity** (default)        | Unified timeline: `customer_event` + order events summaries (F18) + messages sent (F19) + loyalty events (F20) + notes. Filter chips by type. Note composer at top (Markdown, pin toggle, link to order select). Infinite scroll. |
| **Orders**                    | Table: number, date, channel, status, payment status, fulfillment status, total; filters status/channel; link to order; "Create draft order for customer" button (F18).                                                           |
| **Checkouts**                 | Active & abandoned checkouts (F15): channel, lines count, value, last activity, recovery sent?; actions send recovery / convert to draft.                                                                                         |
| **Addresses**                 | Address cards grid; Add / Edit (modal Address form) / Delete (confirm) / Set default billing/shipping; validation status pill.                                                                                                    |
| **Wishlists**                 | Lists with item count, visibility; expand to items (image, name, variant, added price → current price with drop %, availability). Read-only in v1 (see §17 Q11).                                                                  |
| **Reviews**                   | Customer's reviews with status, rating, product; quick moderate actions.                                                                                                                                                          |
| **Loyalty**                   | F20 widget: balance, tier, lifetime points, recent ledger, "Adjust points" (F20 permission).                                                                                                                                      |
| **Store credit & gift cards** | F13 widget: balances per currency, ledger link, "Issue credit", gift cards issued to / used by customer.                                                                                                                          |
| **Payment methods**           | F16 saved methods (brand, last4, expiry, gateway) with Delete (permission `payments:write`).                                                                                                                                      |
| **Sessions**                  | Active sessions: device, method, IP (geo-approx), created, last used, kind (impersonation); revoke per row / all.                                                                                                                 |
| **Privacy**                   | GDPR requests list for this customer; buttons Request export / Erase; consent history (F19).                                                                                                                                      |

**Edit profile** (drawer): same fields as create + status reason display; email change by staff shows warning "The customer will sign in with the new email. Existing sessions remain valid." with option "Sign out all sessions".

**Impersonate modal**: channel select (channels with storefront URL), reason textarea (10–500 chars, required: "Explain why you need to view the account as the customer"), info box listing restrictions (BR-F14-32) and duration; button **Start impersonation** opens storefront URL in a new tab; error states: "No storefront URL configured for this channel" (link to channel settings).

**Merge wizard** (from duplicates or bulk): Step 1 choose target (radio: which profile survives; default = registered account, else more orders, else older). Step 2 field resolution table (Field | Source value | Target value | Keep: radio) for name, phone, locale, company, VAT ID, note, birth date. Step 3 summary of what moves (counts per module from a dry-run `customer.merge` with `dry_run: true`) and conflicts (duplicate reviews, identity conflicts). Step 4 type target email to confirm → **Merge** (destructive red). Result toast + redirect to target.

**Erase modal**: explains irreversibility and retained records; checkboxes "Erase immediately (skip grace period)" and "Also remove review text"; legal basis note textarea (required); type "ERASE" to confirm.

**Delete modal**: "The account will be disabled and personal data erased after N days. You can restore it until then." → Delete.

### 12.4 Customer groups (`/customers/groups`)

List columns: Name (color dot), Kind (Static / Rule-based), Members (count; rule-based shows "recomputed 3 h ago" and status spinner while running), Used by (counts of price lists, promotions, vouchers, tax exemptions — via F12/F13 reference queries; clickable), Status, Updated. Filters: kind, status. Bulk: archive, delete.

**Group editor** (`/customers/groups/:id`):

- General: Name*, Slug (auto, editable), Description, Color (swatch picker), Visible to storefront (toggle), Auto-assign new customers (static only).
- Kind selector on create only (radio cards with explanations).
- **Rules builder** (rule-based): rows "Field ▾ · Operator ▾ · Value editor" (editor per field type: number, money+currency, date relative/absolute, multi-select countries, tag input, group select), "+ Add condition", "+ Add condition group" (one level), Match all/any toggle. Live **Preview**: "≈ 1 284 customers match" with sample of 10 (calls `customer_group.preview_rules`, debounced 800 ms) — errors inline ("Choose a currency"). Save shows confirm "Membership will be recomputed. Customers may gain or lose prices and promotions tied to this group."
- Members tab: customer table (same component as list, filtered), Add members (customer picker modal with search; or "Add by filter" → bulk), Remove (bulk), "Valid until" column for static.
- Usage tab: price lists (F12), promotions/vouchers (F13), tax exemptions (F12), loyalty/automation references (F19 segments referencing `member_of_group`).
- Empty state (no groups): "Group customers to give them special prices, promotions or tax treatment." + Create group.

### 12.5 GDPR requests (`/customers/gdpr-requests`)

Columns: Request ID, Type (Export/Erasure), Subject (email or "erased subject #hash8"), Source, Status, Scheduled for, Created, Completed. Filters: type, status, date. "New request" asks for the type and an email (a customer or a guest) in a dialog. Row → detail drawer: status and dates, per-module sections with records and what was retained and why, download (export, if not expired), Cancel and Reject with a reason (pending or scheduled), Retry (failed), and a note while a due erasure waits for open orders. Top banner when any request is older than 25 days and not completed: "GDPR requests must be fulfilled within one month."

### 12.6 Reviews moderation queue (`/reviews?tab=queue`)

Split view: left list (pending reviews, oldest first; filters: rating, verified, has media, reported, moderation reason, locale, product, channel); right panel: selected review.

Review panel content: product (thumbnail, name, link), variant; author (name, email for staff, link to customer, "n reviews, m published"); rating stars; title; body with **highlighted** profanity matches and URLs; media gallery (per-item approve/reject); badges (Verified purchase → order link, Incentivized, Guest); auto-moderation explanation ("Held because: rating 2 < 4", "Spam score 0.62: contains URL, same IP 3 submissions"); reports list (reason, comment, date); actions.

Actions & shortcuts: **Approve** (`A`), **Reject** (`R` → reason select: profanity, spam, off topic, personal info, duplicate, fake, other + optional note + "Notify author" checkbox), **Skip** (`S`), **Reply** (`P` → inline editor; publish toggle), **Feature** (`F`), **Edit** (`E`; intended only for masking PII/profanity — emits `review.updated`, recorded in the audit log, no public marker), navigation `J/K`. Bulk mode: checkboxes + Approve/Reject selected.

Empty state: "🎉 Queue is empty. New reviews needing attention appear here." + link to All reviews + "Adjust auto-publish rules".

### 12.7 All reviews (`/reviews?tab=all`)

Table columns: Product, Rating, Title/excerpt, Author, Verified, Status, Helpful (👍/👎), Reports, Media, Reply (✓), Locale, Channel, Submitted, Published. Filters: status, rating, product, category (via F08), verified, has media, has reply, reported, locale, channel, date range, source. Sort: submitted, rating, helpful, reports. Bulk: approve, reject, unpublish, delete, export (F23). Row → review detail page (same panel as queue + history of moderation actions from audit log).

Product detail (F07) shows a **Reviews** card provided by F14: average, count, histogram bars (click filters the review list), latest 3 reviews, "Manage reviews" link.

### 12.8 Reports (`/reviews?tab=reports`)

Grouped by review: review excerpt, report count, reasons breakdown, first/last reported; actions Dismiss all (`review.report_resolve dismiss`), Uphold (reject review). Filters: reason, status.

### 12.9 Settings → Customer accounts

Sections (each with Save; unsaved-changes guard):

1. **Sign-in methods**: toggles Password, Magic link, Email OTP, SMS OTP (disabled with hint when F19 SMS not configured), Passkeys (+ RP IDs/origins list editor with validation "Must be a registrable domain of an allowed origin"), Passwordless signup.
2. **Social login**: provider cards (Google, Apple, Facebook, + "Add OIDC provider"); each opens a drawer: client ID, secret (write-only field showing "•••• f3a1 — Replace"), Apple team/key ids & private key upload (.p8), scopes, auto-link verified email toggle, allowed redirect URIs; **Test connection** button (`test_social_provider`) with result.
3. **Registration & confirmation**: require email confirmation, allow login without confirmation, guest profile creation, guest claim mode, require phone, collect birth date/gender, minimum age.
4. **Passwords & security**: minimum length (slider 8–64), breached password check, lockout threshold/minutes, session lifetimes (sliding days, absolute days, no-remember hours).
5. **Links**: allowed redirect URLs (list editor) for per-request overrides; account-deletion path; read-only preview of the F05 channel URL templates used for account emails (per channel) with a link to Channel settings to edit them.
6. **Impersonation**: enabled, max minutes, allow checkout completion, storefront path.
7. **Wishlists**: max lists, anonymous TTL, price-drop threshold %, cooldown days.
8. **Privacy**: deletion grace days, export link TTL, financial retention years, reporting currency override.

Validation messages are shown inline, e.g. "Absolute session lifetime must be ≥ sliding lifetime (30 days)".

### 12.9a Customer types (`/customers/types`) — 03 C-20

Reached from the Customers sidebar ("Customer types", gear icon) and Configuration › Customers.

- **List**: Name, Attributes (count), Customers (count → filtered customer list), Default (star), Updated. Button **Create customer type**; row menu Set as default, Duplicate, Delete (modal with reassign select when in use).
- **Editor** (`/customers/types/:id`): General (name, slug, description, default toggle); **Attributes** card — table Attribute (name + input-type icon), Section (`group_label`), Editable by customer (toggle), Required at registration (toggle, only when editable), drag handle; **Assign attributes** opens a picker of `customer_type` attributes with search and "Create attribute" (F06 wizard with _Used for: Customers_ locked); unassign shows impact ("Values on 1 204 customers will be deleted"). Preview pane: the customer form as staff sees it and as the shopper sees it (storefront-editable fields only).
- **Customer attributes** (`/attributes?type=customer`): the F06 attribute list filtered to the `customer_type` family (Configuration › Customers › Customer attributes).

### 12.10 Settings → Reviews

Sections: General (enabled, guest reviews, require verified purchase, verification rules), Content (min/max body, require title, media & video limits), **Auto-publish** (mode radio; rules builder like groups with review fields; preview "Last 30 days: 82 % of reviews would be auto-published" via dry-run over recent reviews), Filters (profanity on/off, action, custom words & allow-list textareas one per line with counters, spam thresholds sliders, external moderation switch (every installed app subscribed to `review.moderate` is asked)), Reports (auto-hide threshold), Editing (allow author edit, window), Review requests (enabled, delay days, fallback days, token TTL, max products; link built from the channel's `review_request` URL template; note "Messages are sent by Automations — open the 'Review request' journey" with deep link to F19 template journey), Structured data (enabled, min reviews, max reviews), Display (author name format, Bayesian prior weight).

---

## 13. Edge cases & failure modes

| #   | Case                                                               | Handling                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | Shopper registers with email of a guest profile that has 12 orders | Claim flow (§8.9); orders visible after confirmation; `customer.account_claimed {orders_linked: 12}`                                                                                                                        |
| E2  | Two concurrent registrations same email                            | Unique index → second gets `EMAIL_ALREADY_REGISTERED`                                                                                                                                                                       |
| E3  | Guest checkout completes with email of a **disabled** customer     | Order attaches to the disabled customer (financial record); F15 does not block guest checkout for disabled accounts unless setting in F15 `block_disabled_customer_emails` (F15)                                            |
| E4  | Social login returns Apple private relay email                     | Stored on identity with `is_private_relay_email`; if creating account, customer.email = relay email; duplicate detection flags name+address matches                                                                         |
| E5  | Social provider changes the user's email                           | Identity matched by `sub`; customer email unchanged; identity.email updated                                                                                                                                                 |
| E6  | Same session used from two tabs at once                            | No conflict: one token; the sliding expiry is extended at most once per 60 s (§8.7)                                                                                                                                         |
| E7  | Session token stolen                                               | Not detected through token reuse (06 §5.2 applies to shoppers too). The shopper can revoke sessions from the account page, and a password change revokes all other sessions                                                 |
| E8  | Token used after the customer is disabled                          | Rejected on the next request: session and customer status are read on every request                                                                                                                                         |
| E9  | _(removed)_ Signing key compromised                                | Not applicable: there are no signed tokens and no signing keys (06 AU-21)                                                                                                                                                   |
| E10 | Customer changes email to one existing as guest profile            | `EMAIL_ALREADY_REGISTERED`; support may merge                                                                                                                                                                               |
| E11 | Merge where both have active checkouts in same channel             | F15 cart-merge rules applied on `customer.merged`                                                                                                                                                                           |
| E12 | Merge where both reviewed same product                             | Priority rule (§8.18); summary adjusted in same transaction                                                                                                                                                                 |
| E13 | Merge source has loyalty points pending                            | F20 moves lots including pending status                                                                                                                                                                                     |
| E14 | Rule-based group references deleted tag/channel                    | Condition evaluates false; group flagged `last_recompute_error = "stale reference: channel chn_…"`; dashboard warning                                                                                                       |
| E15 | Group recompute moves 50 000 customers out of a price-list group   | Events batched; F12/F13 caches invalidated by `customer.group_membership_changed`; checkouts re-price lazily via `price_hash` (group ids part of hash)                                                                      |
| E16 | Erasure requested while orders are unpaid/unfulfilled              | Erasure **blocked** with `ACTIVE_ORDERS` unless `force` (staff) — open orders (unconfirmed, unfulfilled, partially fulfilled) need contact data. A deletion never blocks; when it is due while orders are open, it waits until the last one completes (max 90 days) |
| E17 | Erasure of customer with pending GDPR export                       | Export cancelled; bundle deleted                                                                                                                                                                                            |
| E18 | Export bundle > 10 MB                                               | Request fails with `file_not_stored`; splitting into parts is not built                                                                                                                                                                |
| E19 | Product deleted that has reviews                                   | Soft delete: reviews hidden; hard delete (purge after 30 d) cascades reviews & summary                                                                                                                                      |
| E20 | Variant deleted referenced by review/wishlist                      | `variant_id` set NULL; review keeps product; wishlist item becomes product-level                                                                                                                                            |
| E21 | Review body contains email/phone                                   | Spam signal + `personal_info` reason; held                                                                                                                                                                                  |
| E22 | Review token reused for second product                             | Allowed (token lists product ids); same product twice → ALREADY_REVIEWED                                                                                                                                                    |
| E23 | Review submitted in locale not enabled                             | Accept, map to closest enabled base locale (`pl-PL` → `pl`), else default locale; store original in metadata `_submitted_locale`                                                                                            |
| E24 | Votes from bots                                                    | Anonymous votes rate-limited (30/IP/hour), fingerprint per day; captcha optional                                                                                                                                            |
| E25 | Anonymous wishlist token lost                                      | List expires after TTL; no recovery                                                                                                                                                                                         |
| E26 | Wishlist item price in a channel the shopper never used            | Price drop computed in wishlist.channel only                                                                                                                                                                                |
| E27 | Price drop due to temporary promotion that ends next day           | Alerts respect cooldown; `last_price_alert_amount` prevents re-alert at same price                                                                                                                                          |
| E28 | Impersonated session tries to complete checkout                    | `IMPERSONATION_FORBIDDEN` unless allowed                                                                                                                                                                                    |
| E29 | Staff loses `customers:impersonate` mid-session                    | Next request validates impersonator permission (cached ≤ 60 s) → session revoked                                                                                                                                            |
| E30 | OTP SMS provider down                                              | `customer.otp_requested` delivery fails in F19; storefront can retry after cooldown; error surfaced as `DELIVERY_FAILED` only through F19 delivery status, not to shopper (still `accepted`)                                |
| E31 | Import of customers with unsupported hash algorithm                | Row error `UNSUPPORTED_HASH`; option to import without password and send set-password emails                                                                                                                                |
| E32 | Customer requests deletion while being merged                      | Merge acquires row locks; deletion waits/ fails with CONFLICT and retries                                                                                                                                                   |
| E33 | Stats recompute when exchange rate missing                         | Currency skipped in LTV, `stats` flag `ltv_incomplete: true` in API                                                                                                                                                         |
| E34 | Customer has > 10 000 orders (B2B)                                 | Stats via SQL aggregation (not loading orders); recompute async                                                                                                                                                             |
| E35 | Passkey RP ID not matching storefront domain                       | Registration fails `INVALID_RP_ID`; settings validation prevents misconfiguration                                                                                                                                           |

---

## 14. Non-functional

| Area                              | Requirement                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Performance                       | `customer.list` p95 < 300 ms for 1 M customers with up to 5 filters (indexes §5.1; consent/segment filters via semi-join on indexed F19 tables); `customer.me` < 100 ms; token create (password) < 400 ms (argon2 ~150 ms budget); refresh < 80 ms; `review.list_for_product` < 120 ms (cached per product/locale/sort page 1, invalidated on summary change)                                     |
| Scale                             | 10 M customers/env; 50 M reviews/env; group recompute 1 M customers < 10 min                                                                                                                                                                                                                                                                                                                      |
| Rate limits (storefront, per env) | register 10/IP/h; token_create 20/IP/min & 10/email/min; magic link & reset 5/email/h, 20/IP/h; OTP per BR-F14-21; social callback 30/IP/min; review submit 10/customer/day, 5/IP/h for guests; vote 60/IP/h; report 20/IP/h; wishlist ops 120/token/min; GDPR export 1/customer/24 h                                                                                                             |
| Captcha                           | Optional per-op via F15 captcha provider hook config (shared F04 setting `storefront_captcha`): required on register, guest review, anonymous report after thresholds                                                                                                                                                                                                                             |
| Security                          | Secrets hashed (sha256 for random tokens, argon2id for passwords); constant-time comparisons; session tokens bound to their environment by RLS (06 AU-23); session-token storage: 06 AT-02; no PII in URLs except signed tokens; GDPR download URLs signed (5 min) per click; all staff reads of PII via MCP logged; impersonation audited; `customer_token` and session IPs purged after 90 days |
| Privacy                           | Data minimization: birth date/gender only when enabled; review IP/UA purged after 90 days; analytics consumers receive hashed email only (F22)                                                                                                                                                                                                                                                    |
| Retention                         | `customer_event` life of customer; `customer_session` revoked rows purged after 90 days; `customer_token` 30 days after expiry; `review_vote` indefinitely; GDPR request records 5 years (proof), export files per TTL                                                                                                                                                                            |
| Availability                      | Auth endpoints 99.95 %                                                                                                                                                                                                                                                                                                                                                                            |
| Observability                     | Metrics: login success/failure by method, lockouts, OTP delivery latency, moderation queue size & age, auto-publish rate, rating summary drift, group recompute duration                                                                                                                                                                                                                          |
| i18n                              | Review content not translated in v1 (displayed in original locale; storefront may filter); profanity lists for en, pl, de, fr, es, it, nl, cs, sk, pt (others: custom words only)                                                                                                                                                                                                                 |
| Accessibility                     | Dashboard queue fully keyboard operable; star ratings have text equivalents                                                                                                                                                                                                                                                                                                                       |

---

## 15. Acceptance criteria

- **AC-F14-01** Given password login enabled, When a shopper registers with a new email and confirmation required, Then a customer with `is_guest_profile=false, is_email_confirmed=false` is created, `customer.created` and `customer.confirmation_requested` (with token) are emitted, and no tokens are returned when `allow_login_without_confirmation=false`.
- **AC-F14-02** Given a guest profile with 3 orders for `anna@example.com`, When Anna registers and confirms her email, Then the same customer row becomes registered, `customer.account_claimed {orders_linked: 3}` is emitted and `customer.orders_list` returns the 3 orders.
- **AC-F14-03** Given 10 failed password attempts (threshold 10), When the 11th attempt has the correct password within 15 minutes, Then `INVALID_CREDENTIALS` is returned and a `login_locked` timeline event exists; a magic link sign-in still succeeds.
- **AC-F14-04** _(amended)_ Given a session revoked with `customer.token_revoke`, When its token is presented on the next request, Then the request fails with `CUSTOMER_TOKEN_INVALID` and the token never works again.
- **AC-F14-05** Given a customer is disabled, When any of their session tokens is used on the next request, Then the request fails with `ACCOUNT_DISABLED`.
- **AC-F14-06** Given Google login with verified email matching an existing customer and auto-link on, When the callback completes, Then a `customer_identity` is linked and tokens returned; with Facebook (auto-link off) the result is `ACCOUNT_EXISTS_LINK_REQUIRED` with a `link_token`.
- **AC-F14-07** Given a password-reset request for a non-existent email, Then the response is `{accepted: true}` and no event is emitted.
- **AC-F14-08** Given an OTP code, When 5 wrong codes are submitted, Then the 6th attempt (even correct) returns `TOO_MANY_ATTEMPTS`.
- **AC-F14-09** Given a staff user with `customers:impersonate`, When impersonating with a 20-char reason, Then an impersonation session token valid ≤ `impersonation_max_minutes` is returned, `customer_event impersonation_started` and an audit entry exist, and `customer.password_change` with that token fails `IMPERSONATION_FORBIDDEN`.
- **AC-F14-10** Given a rule-based group `orders_count ≥ 5`, When a customer's 5th order is placed, Then within 60 s the customer is a member and `customer.group_membership_changed {added_group_ids: [g]}` is emitted.
- **AC-F14-11** Given a static group referenced by an F12 price list, When `customer_group.delete` is called without force, Then `DEPENDENCY` is returned.
- **AC-F14-12** Given customers A (source) and B (target) both with reviews of product P (A published verified, B pending), When merged, Then A's review is re-pointed to B and kept, B's pending review is soft-deleted, product summary count unchanged, A has status `merged`, `customer.merged` emitted.
- **AC-F14-13** Given an erasure request completes, Then customer email matches `erased-…@invalid.invalid`, addresses/credentials/sessions are deleted, orders keep totals and SKUs without the person (F18 §8.19), invoices are listed under `retained`, and `customer.erased` contains no PII.
- **AC-F14-14** Given an export request, When completed, Then the ZIP contains `manifest.json`, profile, addresses, orders, reviews, wishlists, consents, loyalty and messages sections, and the download URL expires after `gdpr_export_link_ttl_days`.
- **AC-F14-15** Given an anonymous wishlist with 3 items (1 overlapping), When the shopper signs in passing `anonymous_wishlist_token`, Then the default wishlist contains the union (overlap counted once), the anonymous list is deleted and `wishlist.merged` emitted.
- **AC-F14-16** Given a wishlist item added at 200.00 PLN and threshold 5 %, When the variant price changes to 189.00, Then `wishlist.item_price_dropped {drop_percent: 5.5}` is emitted once; a further change to 188.00 within 7 days emits nothing.
- **AC-F14-17** Given review settings default rules, When a verified purchaser submits rating 5 without profanity/media, Then the review is `published` immediately and the summary count increments; rating 3 → `pending` with `moderation_reason = low_rating_review`.
- **AC-F14-18** Given a customer already reviewed product P, When they submit another review of P, Then `ALREADY_REVIEWED`.
- **AC-F14-19** Given a review body containing a custom blocked word and `profanity_action = hold`, Then the review is `pending` with `moderation_reason = profanity` and matched words in `auto_moderation`.
- **AC-F14-20** Given 3 distinct reports on a published review and threshold 3, Then the review becomes `pending` (`reported`), `review.unpublished` is emitted and the summary decrements.
- **AC-F14-21** Given a product with 0 published reviews, Then structured data returns no `aggregateRating`; with 2 published (5 and 4), it returns `ratingValue "4.50"`, `reviewCount 2`.
- **AC-F14-22** Given an order fulfillment delivered on day D and delay 7, Then `review.request_due` is emitted on D+7 at 10:00 store time once per fulfillment, listing ≤ 5 unreviewed products with signed review URLs; a review submitted via that token is verified.
- **AC-F14-23** Given a review author votes their own review, Then `CANNOT_VOTE_OWN_REVIEW`.
- **AC-F14-24** Given 1 M customers, When filtering `orders_count ≥ 2 AND last_order_at within 90 days AND country = PL`, Then p95 latency < 300 ms.
- **AC-F14-25** Given `customer.list` via MCP without `include_pii`, Then emails are masked.
- **AC-F14-26** Given sensitive event `customer.password_reset_requested`, Then a webhook endpoint subscribed via wildcard `customer.*` does not receive it; an endpoint of an app with `customers:write` subscribed explicitly does.
- **AC-F14-27** Given a passkey with stored sign_count 10, When an assertion arrives with sign_count 7, Then authentication fails `PASSKEY_CLONED` and the credential is flagged.
- **AC-F14-28** Given the RFM job with ≥ 50 ordering customers, Then every such customer has R/F/M in 1–5 and a segment from §8.4.

- **AC-F14-29** (03 C-20) Given customer type _Made-to-measure_ with attributes Chest (numeric, cm, required) and Fit preference (dropdown, editable by customer): when staff creates a customer of that type without Chest, the API returns `REQUIRED` on `attributes.chest`; when the shopper updates Fit preference via `customer.me_update` it succeeds, and updating Chest returns `FORBIDDEN_FIELD`; changing the customer's type to _Retail_ deletes both values and `customer.updated.changes.attributes_removed` lists them; erasure deletes all `customer_attribute_value` rows.

---

## 16. Build slices

| Slice                                              | Scope                                                                                                                                                                                                                                                                                                                                                                                                                | Depends on                                                                                  | Deliverable / done when                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **F14.1** Customer core                            | `customer`, `customer_address`, `customer_note`, `customer_event`; Admin CRUD, addresses, notes, tags, metadata, list with basic filters/search; events `customer.created/updated/deleted`, address events                                                                                                                                                                                                           | F02, F04 core, F05                                                                          | Admin API + MCP tools; AC-F14-24 (basic filters)                |
| **F14.2** Dashboard customers list & detail shell  | List (columns, filters subset, saved views), create drawer, detail with profile/addresses/notes/activity tabs                                                                                                                                                                                                                                                                                                        | F14.1, F25                                                                                  | UI screens 12.1–12.3 (without module widgets)                   |
| **F14.3** Storefront auth — password & tokens      | `customer_login`, `customer_identity` (password credential), `customer_session`, `customer_token`, `customer_account_settings` (auth subset); the per-environment Better Auth shopper instance on the scoped transaction (06 §4, §6; settle 06 AT-01 for password rules first); register/confirm/token create/revoke/verify, reset/set/change password, email change, lockout, rate limits, sensitive event handling | F14.1, F04 (rate limiter)                                                                   | AC-F14-01, 03, 04, 05, 07                                       |
| **F14.4** Passwordless & social & passkeys         | magic link, OTP, social providers (Google, Apple, Facebook, OIDC), passkeys, identity link/unlink, settings UI sections 1–2                                                                                                                                                                                                                                                                                          | F14.3, F19 (delivery of OTP/links; can stub with webhook)                                   | AC-F14-06, 08, 27                                               |
| **F14.5** Account self-service API                 | `customer.me*`, addresses, orders/returns history (F18 read), sessions, deletion request/confirm (soft delete)                                                                                                                                                                                                                                                                                                       | F14.3, F18 read models                                                                      | Storefront account ops §9.6                                     |
| **F14.6** Guest profiles, claim, stats & RFM       | `resolve_for_order`, claim on confirmation, stats recompute consumers, RFM nightly job, stats UI card                                                                                                                                                                                                                                                                                                                | F14.3, F18 events                                                                           | AC-F14-02, 28                                                   |
| **F14.7** Customer groups                          | `customer_group`, `customer_group_member`, rules engine, incremental + full recompute, preview, pricing context contract, groups UI                                                                                                                                                                                                                                                                                  | F14.6 (stats fields), F20/F19 read contracts optional (conditions disabled until available) | AC-F14-10, 11                                                   |
| **F14.8** Impersonation                            | impersonate/end, restrictions, banner data, UI modal, audit                                                                                                                                                                                                                                                                                                                                                          | F14.3, F02 audit                                                                            | AC-F14-09                                                       |
| **F14.9** Duplicates & merge                       | detection, merge orchestration for F14 tables, `customer.merged` event, merge wizard UI                                                                                                                                                                                                                                                                                                                              | F14.1, F14.7                                                                                | AC-F14-12 (F14 parts); other modules' consumers in their slices |
| **F14.10** GDPR                                    | `gdpr_request`, section registry, export bundle (F14 sections + registry for others), erasure pipeline, UI 12.5, modals                                                                                                                                                                                                                                                                                              | F14.9, F09                                                                                  | AC-F14-13, 14                                                   |
| **F14.11** Wishlists                               | `wishlist`, `wishlist_item`, storefront/admin ops, anonymous + merge on login, sharing, add-to-checkout (F15 op), price-drop & back-in-stock detection                                                                                                                                                                                                                                                               | F14.3, F07, F15 (add-to-checkout only)                                                      | AC-F14-15, 16                                                   |
| **F14.12** Reviews core                            | `product_review`, `review_media`, `review_reply`, `review_vote`, `review_report`, `product_rating_summary`, `review_settings`; submission, verification, votes, reports, summary, storefront list                                                                                                                                                                                                                    | F14.3, F07, F09, F18 (verification)                                                         | AC-F14-18, 21, 23                                               |
| **F14.13** Moderation & filters                    | profanity/spam filters, auto-publish rules, external moderation hook, queue UI, all-reviews UI, reports UI, settings UI                                                                                                                                                                                                                                                                                              | F14.12                                                                                      | AC-F14-17, 19, 20                                               |
| **F14.14** Review requests & structured data       | review request scheduler & token, `review.request_due`, structured data contract for F07/F21, product detail card                                                                                                                                                                                                                                                                                                    | F14.12, F18 fulfillment events                                                              | AC-F14-22, 21                                                   |
| **F14.16** Customer types (03 C-20)                | `customer_type`, `customer_type_attribute`, `customer.customer_type_id`, settings defaults; ops §9.3.1; storefront `attributes`; list filters/columns; detail card 2a; screens §12.9a; GDPR/merge hooks                                                                                                                                                                                                              | F14.1, F06 (`customer_type` family + `customer_attribute_value`)                            | AC-F14-29                                                       |
| **F14.15** MCP composite tools & dashboard widgets | `customer_360`, `customers_find_and_tag`, `reviews_triage_summary`; detail tabs integrating F13/F15/F16/F19/F20 widgets                                                                                                                                                                                                                                                                                              | all above + host modules                                                                    | AC-F14-25                                                       |

Parallelization: after F14.3, slices F14.4/5/6/8/11/12 can proceed in parallel; F14.13–14 after F14.12; F14.9–10 after F14.7.

**Build note F14.11 (first cut).** Built: `wishlist`/`wishlist_item`, the four wishlist settings on `customer_account_settings`, storefront ops `storefront_wishlist.list/get/create/create_anonymous/update/delete/item_add/item_update/item_remove/rotate_share_token/get_shared`, admin `wishlist.list/get`, the merge at sign-in (`customer.token_create` and `customer.confirm_account` take `anonymous_wishlist_token` and return `wishlist_merge`; overlapping items keep the larger quantity and the earlier add), and price-drop detection as the `wishlist_alerts` consumer of `variant.price_changed` (F04 §9.9.3), emitting `wishlist.item_price_dropped`. Deviations: the anonymous token travels in the request body (`anonymous_token`) rather than an `X-Wishlist-Token` header, because storefront handlers read no custom headers; the anonymous token is stored only as its SHA-256. Deferred to a follow-up: `item_move`, `items_add_to_checkout` (needs the F15 op), `copy_shared`, product demand reporting, back-in-stock detection (needs the F10 availability event), and the purge job for expired anonymous lists.

**F14.12 build notes (migration `0096_storefront_features`).** Tables `product_review`, `review_media`, `review_reply`, `review_vote`, `review_report`, `product_rating_summary`, `review_settings` as §5.14–5.18, §5.20–5.21 (`rev_`/`rrp_` public ids; the dashboard full-text index waits for the F14.13 review list UI). Storefront: `review.list_for_product`, `review.get_summary`, `review.submit`, `storefront_review.update`, `storefront_review.delete` (the §9.8 author edit and delete, renamed because the Admin `review.update`/`review.delete` hold those names), `review.vote`, `review.report`; Admin: every §9.4 review operation except `review.media_moderate`. Verified purchase (§8.12) goes through the `ReviewPurchases` port, F18's adapter `apps/api/src/orders/review-purchases.ts`; products and F07's `product.set_rating_cache` through `ReviewCatalog` (`apps/api/src/products/review-links.ts`, which writes only when the average or count changed; the coalesced `product.updated` is F07's to add). The §8.13 decision runs in full with what F14.12 has: the merchant's custom and allow word lists (accents and case folded), the spam signals a review carries itself (links, email/phone, duplicate content in 30 days, capitals, repeated characters, empty extremes); the built-in per-locale dictionaries, leetspeak variants, the IP-rate and account-age signals, `always_hold_if_author_flagged` and the external `review.moderate` hook come with F14.13. The §8.14 summary is updated in the transaction of every transition; the environment mean is computed from the summaries (4.0 below 50 reviews) instead of a nightly cache, `product.rating_summary_updated` is emitted on every change (no 60 s throttle yet), and drift is corrected by `product_rating_summary.recompute` until the nightly job exists. The structured data fragment is `reviewStructuredData(environment, product, locale)` in `apps/api/src/customers/review-structured-data.ts`, for F07/F21's JSON-LD. Not yet: review media and `review.media_upload_create` (F09 upload sessions), captcha for guests, review request tokens and `review.token_info` (F14.14). A reply without `author_display_name` signs with the store name from F05's settings (`storeDisplayName`, C-27); the " team" suffix of §5.16 is shopper-facing text and waits for F26 server-side message rendering. Votes and reports of a shopper who is not signed in are keyed by a daily hash of IP and user agent until F19 visitor ids exist.


**F14.10 build notes (migration `0132_gdpr_request`).**

- Built: `gdpr_request` with the operations of §9.3 and §9.6, the job `customers.privacy` (every minute, one transaction per request), the sections of §8.16 in every module that holds personal data, the page of §12.5 and the Privacy card on the customer page (requests, Request export, Erase). The migration opens a scheduled erasure for every customer deleted before it.
- The worker consumers `search_privacy` (F22) and `inventory_privacy` (F10) are gone: their work is a section now. F19 still accepts `customer.deleted` with `erased`; nothing sends it, `customer.erased` is the event.
- `gdpr_request.create` accepts a customer whose deletion already waits: `immediate` brings that request forward.
- An error in a section never reaches the request or the logs with its text, only its kind.
- Not built: requests by a guest in the shop (`pending_verification`, §7.4), exports over 10 MB (E18), the staff alert `customer.gdpr_request` (nothing raises staff alerts of this module yet; the page warns about requests older than 25 days), saved payment methods (F16.8 has no table yet), the message after an erasure (the address is gone by then), the count badge in the sidebar (no badge source is connected yet, F25).

**F14.13 build notes (moderation and filters, as built).**

- **Built-in dictionaries (§8.13 step 2).** `apps/api/src/customers/review-profanity.ts`. One list for `bs`/`hr`/`sr`/`cnr` (reviews mix the three; Latin and the common Cyrillic forms), one each for `en` and `de`; another locale uses the English list. The review's `locale` picks the list. The lists hold vulgarities and slurs only, never words of an honest complaint ("prevara", "smeće", "scam"): a bad review is not held for being bad. The merchant's `profanity_custom_words` extend the list and `profanity_allow_words` lift entries from both.
- **Matching.** Words match whole, folded (lower case, no accents, `đ` → `dj`). `leetspeak_variants` of a token are:
  - the token with leet characters read as letters (`0 1 3 4 5 7 8 @ $ ! |`);
  - the token with separators dropped (`f.u.c.k`);
  - the token with letter runs collapsed (`fuuuck`).
  Punctuation around a word is not leetspeak (`shit!`). Masking (`profanity_action = mask`) replaces the whole matched token, leet included, and keeps the punctuation around it.
- **Spam signals about the author (§8.13 step 3):**
  - `ip_rate` (0.5): two other reviews of the environment from the same `submitted_ip` in the last 10 minutes. Storefront submissions only; an author's edit has no IP.
  - `new_account` (0.2): the author's customer account is younger than 10 minutes and the purchase is not verified.
- **`always_hold_if_author_flagged`.** The spec does not define "flagged". As built: an earlier review of the same author (customer id, or e-mail for a guest) is `rejected` with `moderation_reason` `spam`, `fake` or `profanity`. With the rule on, such a review goes to `pending` with `moderation_reason = other`. That check comes after the spam hold and before `auto_publish_mode = always` and the rules. `auto_moderation.author_flagged` records it for the queue's explanation.
- **`auto_moderation.rules_evaluated`** items are `{field, op, value, actual, passed}`: the condition's value and the fact it was compared with. The queue explains a hold from them. Rows moderated before F14.13 have no `value` or `actual`; the UI then takes the value from the current rules.
- **`review.list` `order`:** `newest` (default) or `oldest`. Keyset on the time-ordered id; the queue uses `oldest`.
- **Dashboard (§12.6–12.8, §12.10).** One page, `/reviews` (`reviews:read`), with the tab in the URL: `?tab=queue|all|reports|settings`, the open review as `review=`, and the filters. This replaces the three `/catalog/reviews/…` routes, because the store navigation already links `/reviews`.
  - **Queue:** pending reviews oldest first. Filters: rating, verified, has media, reported, moderation reason. Split view. The panel shows the badges (verified, guest, incentivized, featured), the explanation (blocked words, spam score with its signals, failed rules with value and actual, flagged author) and the reports.
  - **Actions in the queue:**
    - Approve; Reject (reason, note, "Notify author"); Skip;
    - Unpublish / Reopen; Feature (`review.update` `is_featured`); Reply (text and a public switch); Delete (with confirmation).
    - Bulk approve or reject through `review.bulk_moderate`. A bulk reject takes the reason, the staff note and "Notify author", and applies them to each review.
  - **All reviews:** the §12.7 columns that `ReviewSchema` has, filtered by status, rating, verified, media, reported and reason. A row opens the same panel.
  - **Reports:** filtered by status, grouped by review in the client, with the count, the reasons and the first and last date. Actions: Dismiss all, Uphold.
  - **Settings:** every `review_settings` field, in the §12.10 sections. The auto-publish rules editor has a field, a comparison and a value per condition, match all/any, and "always hold flagged authors". A save sends only the changed fields, with `expected_version`.
  - Every action is hidden without its permission.
- **Dashboard data (second pass of F14.13):**
  - `Review` carries `product {id, name, slug, thumbnail}` and `variant {id, name}` through the `ReviewCatalog.displays` port (F07's adapter `apps/api/src/products/review-links.ts`; deleted products and variants still show). The panel and tables show the thumbnail (F09 `asset.preview_urls`), the name as a link to the product and the variant name.
  - `review.get` adds `order {id, number}` of a verified purchase through `ReviewPurchases.ordersOfLines` (F18's adapter) and `author_stats {reviews, published}` (customer, or e-mail for a guest). The panel links the order and the customer.
  - `review.list` takes `category_ids` (F08's `productIdsInCategories`, 03 C-27, subcategories included) and `sort` `rating_desc`, `rating_asc`, `helpful` or `reports` (newest first among equals, offset cursor). All reviews has the category filter (the first 100 categories) and the sort.
  - `review.reports_list` takes `reason[]`, and each report carries `review {rating, title, excerpt, status, product_name}` (excerpt: the first 160 characters). The reports tab filters by reason and shows the excerpt without a `review.get` per group.
  - Keyboard shortcuts in the queue (A approve, R reject, S skip, P reply, F feature, J/K next and previous; not while typing or with a dialog open), listed above the split view.
  - The panel opens the review's audit history (F02 `ResourceHistory`, `audit_log.list_for_resource` with `product_review`); F02 maps `product_review` to `reviews:read`, so moderators see it without `org.audit_log:read`.
  - With this the Reviews link is in the sidebar (Customers), no longer `planned`.
- **Not built:**
  - server-side grouping of reports;
  - per-media moderation (`review.media_moderate`): review media upload waits for F09 upload sessions (F14.12), so no review has media yet.

**External moderation (as built, F14.13).** `review.moderate` (03 C-11, F04 §9.6), called through the sync extension framework:

- **Declaration.** Chain point, owner F14, 5 s, permission `reviews:read`. Response `{ verdict: publish|hold|reject, reason?: text ≤ 200, scores?: { name: number } }`. The reason is free text for staff, not an enum: the review's own `moderation_reason` is always `external_moderation`.
- **Which app.** There is no app setting. With `external_moderation_enabled` every active sync endpoint subscribed to the point is asked, and the strictest verdict wins (reject, hold, publish).
- **When.** When a shopper submits or edits a review, after the built-in filters. A review the filters reject is not sent out. An app never overrides the filters: `publish` only means that it has no objection.
- **Failure.** A timeout, an invalid answer, an open circuit or no installed app holds the review (`pending`, `external_moderation`).
- **Stored.** `auto_moderation.external = { verdict, reason, scores, error }`; `error` is `no_app` or the framework's failure reason. The queue explains it.
- **Request.** `media` is empty until reviews can have media.
- **Dry-run.** `review_settings.preview_auto_publish` does not call the apps; it reuses the stored verdict while the switch is on.

**Auto-publish dry-run (as built, after F14.13).** `review_settings.preview_auto_publish`:

- **Operation.** Admin, `reviews:read`, `POST /review-settings/preview-auto-publish`, a read action with no writes and no events.
- **Input.** Optional proposed values for the moderation settings: `auto_publish_mode`, `auto_publish_rules`, the profanity fields, and the spam switch and thresholds. A setting left out keeps its current value. `days` defaults to 30, maximum 90.
- **What it counts.** The reviews written in the window, not deleted, newest first, at most 5 000 (`truncated` says there were more). Each one goes through the same decision as on submit: `decide()` in `apps/api/src/customers/review-moderation.ts`, which `moderate()` now calls too.
  - The text is matched again against the proposed word lists. For a masked review, the text as written comes from `private_metadata._original`.
  - The spam score and signals and the flagged-author signal are the ones stored in `auto_moderation` when the review was submitted.
  - The published count of the author is the current one, the review itself left out.
- **Output.** `{days, total, published, pending, rejected, truncated, changed}`. `changed` counts the reviews whose decision differs from `auto_moderation.decision`.
- **Admin.** The Auto-publish section of review settings has **Preview on recent reviews**. It sends the form as it stands, saved or not, and shows "Last 30 days: 82 % of reviews would be auto-published (41 of 50); 8 held, 1 rejected" plus the changed count. It sits inside the settings form, so it needs `reviews:configure` in the UI even though the operation itself needs only `reviews:read`.

**F14.14 build notes (review requests, as built).**

- **Schedule table.** Migration `review_request` (environment; `rrq_` ids) holds one row per fulfillment:
  - `order_id`, `fulfillment_id` (unique per environment), `customer_id`, `email`;
  - `base_at` and `basis` (`delivered` | `fulfilled`);
  - `status` (`scheduled` | `sent` | `skipped`), `skip_reason`, `sent_at`;
  - `token_hash` and `token_expires_at`, and `product_ids[]`.
  The order ids are F18's and carry no foreign key (C-27).
- **Scheduling (§8.15).** A worker consumer (`apps/worker/src/consumers/reviews.ts`) handles two F18 events:
  - `order.fulfillment.delivered` creates the row with `basis = delivered`, or moves an existing `fulfilled` row to it.
  - `order.fulfillment.fulfilled` creates a row with `basis = fulfilled` only when none exists.
  - The due time is computed by the job, not stored: `base_at` + `request_delay_days`, or + `request_fallback_days_after_fulfilled` for `fulfilled`, at 10:00 UTC (F05 has no store timezone yet; the store timezone replaces UTC when it does).
  - A delivery event after a fallback row was sent changes nothing, since `fulfillment_id` is unique.
- **Job `customers.review_requests`** (every 15 minutes, processed by the API `CustomersModule`) runs each due `scheduled` row:
  - It skips the row when `request_enabled` is off (`disabled`) or the order is cancelled (`order_cancelled`). Otherwise it reads the order with F18 `order.get` as the system actor.
  - Lines qualify by the §8.15 rules:
    - the line belongs to the fulfillment;
    - its product is published (`ReviewCatalog`) and is not a gift card;
    - the line is not fully returned;
    - the author has not reviewed the product yet.
  - Qualifying lines are made distinct by product, highest unit price first, at most `request_max_products`. With none the row is `skipped` (`nothing_to_review`).
  - The token is 32 random bytes (base64url). Only its SHA-256 hash is stored, with `token_expires_at = now + request_token_ttl_days`. This replaces the signed token of §8.15: the row is the token's state, so it needs no signing key and can be revoked.
  - The job emits `review.request_due` once per row (§8.15 payload). `review_url` is the channel's `review_request` URL template (F05) rendered per product, with `review_token=<token>` appended; it is null when the channel has no template.
- **Shopper side.**
  - `review.token_info` (Storefront, `POST /review/token-info`) answers `{ valid, products: [{ product, order_line_id, already_reviewed }], author_name_default, expires_at }`. An unknown or expired token is `INVALID_TOKEN`.
  - `review.submit` accepts `review_token`. The product must be one of the token's products. The review is a verified purchase of the token's order line, with `source = review_request`. A guest needs no email (the order's is used). `GUEST_REVIEWS_DISABLED` does not apply.
- **Not yet:** the dashboard settings card (the settings fields exist since F14.12) and the F05 `{review_token}` placeholder (§17 item 14).

---

## 17. Open questions

1. **NEW tables**: `customer_account_settings`, `review_settings`, `review_report` (prefix `rrp`) and the `wli` prefix for `wishlist_item` need registry entries. Alternative: fold account settings into F05 `store_settings` — rejected to keep auth config owned by F14.
2. **Reporting currency** for LTV: read from F22 `analytics_settings.reporting_currency` (per F05 note); F14 keeps an override `stats_reporting_currency`. Confirm F22 exposes it via an internal read contract.
3. **F18 fields relied on**: `sales_order.total_refunded_amount`, `placed_at`, `user_email`; `order_line.product_id`, `quantity_fulfilled`, `quantity_returned`, `quantity_refunded`; internal op `order.reassign_customer(order_ids, customer_id)`. F18 to confirm names.
4. **Guest orders attaching to registered accounts by email** (Saleor parity) vs. strict separation — confirm merchant expectation; GDPR-wise the account owner sees orders only after email confirmation.
5. **Product Q&A** deferred to v2 (proposed tables `product_question`, `product_answer`, reusing moderation pipeline).
6. **Shared reviews across product groups** (colour-split products) — v2 via F07 product grouping.
7. **B2B company accounts** (multiple buyers per company, roles, approvals, net terms) — v2; v1 relies on single-person customers + groups + price lists.
8. **Customer-facing MFA** (TOTP) beyond passkeys — v2?
9. **Review translation** (machine translation of review bodies via F05 translation jobs) — v2.
10. Should `customer.signed_in` be webhook-deliverable by default (volume) — proposed opt-in only.
11. Should staff be able to edit wishlists on behalf of customers (support use case) — v1 read-only.
12. F19 must provide `customer.consent_changed` (or equivalent) event for consent-based group conditions, and `visitor.id` for anonymous wishlist linkage.
13. Captcha provider configuration location (proposed: F04 environment-level bot-protection config shared by F10, F14, F15).
14. F05 URL templates: add `{review_token}` placeholder to `review_request`, and an `account_deletion_confirmation` template key (F14 currently uses `account_deletion_path`).
