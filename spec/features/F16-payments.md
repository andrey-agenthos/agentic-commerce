# F16 — Payments

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-03, R-14, C-26**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F16 · **Layer:** 3 Commerce · **Normative references:** `01-conventions.md` (§1 T-3 test mode, §5 money, §6.3 step 8 tenders, §9 events & sync extension points), `02-entity-registry.md`, F04 §9.6 (sync extension point registry: `payment.*`, `checkout.filter_payment_methods`)
> Tables owned (registry): `payment_gateway_config`, `channel_payment_method`, `channel_payment_settings`, `payment_transaction`, `payment_transaction_event`, `customer_payment_method`, `payment_dispute`.
> Tables added by this spec (NEW — not in registry): `payment_webhook_receipt`, `channel_payment_method_translation`.

---

## 1. Summary

### 1.1 Purpose

F16 is the **payment ledger and gateway orchestration layer**. It follows a Saleor-Transactions-API-like model: every attempt to move money is a **transaction** (`txn_…`) attached to a checkout and/or order, whose amounts (authorized, charged, refunded, canceled, each with a pending counterpart) are derived from an **immutable event log** (`txv_…`). Gateways are either **built-in connectors** (F24 integration connections, e.g. Stripe, Adyen, PayU, Przelewy24, PayPal, Klarna, Mollie), **app gateways** (F04 apps implementing the `payment.*` sync extension points) or **manual/offline methods** (bank transfer, cash on delivery, invoice/net terms, cash on pickup).

### 1.2 In scope

- Gateway configuration, channel payment method availability (country, currency, amount range, customer groups, sort), channel payment settings (flow strategy, capture triggers, funds release).
- Session flow: `payment.gateways_list` → `payment.gateway_initialize` → `payment.transaction_initialize` → `payment.transaction_process` for 3DS/redirect/async methods (BLIK, Przelewy24, PayU, bank redirects, wallets), client-SDK data passthrough.
- Authorize vs charge per channel; capture (full, partial, multiple); void/cancel; refund (full, partial, multiple; requested by F18 granted refunds).
- Transaction amount bookkeeping and the exact algorithms for `charge_status` and `authorize_status` of checkouts and orders.
- Immutable event types (complete enumeration).
- PSP webhooks: signature verification, idempotent inbox, out-of-order handling, status polling.
- Offline/manual methods: payment reference, due dates, mark as paid with proof.
- Saved payment methods (tokenization, SCA, off-session merchant-initiated charges for F11 post-purchase upsell and future subscriptions).
- Disputes/chargebacks with evidence deadlines.
- Fraud signals (PSP risk passthrough, F24 fraud connector hook).
- Reconciliation scope v1 (transactions report + anomaly checks; payout reconciliation deferred).
- Test mode enforcement (01 T-3), PCI scope, currencies & minor units, idempotency toward PSPs, timeouts & retries.
- Admin, Storefront, App and MCP operations; dashboard (payment settings, transaction widget, capture/refund/void dialogs, disputes, transactions report).

### 1.3 Out of scope (v1)

| Item | Decision |
|---|---|
| Storing card numbers / CVV / raw bank credentials | Never (PCI SAQ-A: hosted fields, drop-in, redirect only) |
| PSP payout ↔ transaction reconciliation (settlement files) | v2 (§8.15 scope decision); v1 exposes PSP fee/net passthrough and transaction reports |
| Payment surcharges / fees per method (e.g. COD fee) | v2; v1 workaround: dedicated F17 delivery method "Courier – cash on delivery" with higher price, restricted to COD via `checkout.filter_shipping_methods`/method rules |
| Subscriptions / recurring billing engine | v2 (saved methods + off-session charge are the building blocks) |
| Multi-currency settlement / dynamic currency conversion | Not supported; transaction currency = checkout/order currency |
| Legacy (pre-transactions) payment API | Not provided |
| Installment plans managed by platform | Only via PSP methods (Klarna, PayU installments) as normal transactions |

---

## 2. Dependencies

### 2.1 Requires

| Module | Uses |
|---|---|
| F02 | RBAC, audit log, environment type (production vs non-production for test mode) |
| F04 | Apps & app tokens, sync extension points (`payment.list_gateways`, `payment.gateway_initialize_session`, `payment.transaction_initialize_session`, `payment.transaction_process_session`, `payment.transaction_charge_requested`, `payment.transaction_refund_requested`, `payment.transaction_cancel_requested`, `payment.list_stored_methods`, `payment.stored_method_delete_requested`, `payment.tokenization_initialize_session`, `payment.tokenization_process_session`, `checkout.filter_payment_methods`), outbox, webhooks, idempotency, inbound webhook routing |
| F05 | `channel`, `channel_country`, `currency` (decimals), `country` |
| F09 | `asset` (mark-as-paid proof, dispute evidence files) |
| F14 | `customer` (saved methods, group-based availability) |
| F15 | `checkout` (amount due, currency, addresses, lines), internal ops `checkout.prepare_for_payment`, `checkout.on_payment_status_changed` |
| F18 | `sales_order` (payable total, granted refunds, status), `order_refund` (granted refunds), internal ops `order.on_payment_status_changed`, `order.payment_summary_inputs` |
| F24 | `integration_definition` / `integration_connection` for built-in payment & fraud connectors; `integration_log` for redacted PSP request/response logs |
| F25 | `staff_notification` for alerts (dispute deadlines, stuck payments) |

### 2.2 Consumed by

| Module | Uses |
|---|---|
| F15 | `payment.checkout_summary`, `payment.compute_statuses`, `payment.available_methods`, `payment.transactions_reassign_to_order`, `payment.release_checkout_funds`, method flags `allows_unpaid_completion`, `requires_billing_address` |
| F18 | Order payment statuses, refund execution (`payment.refund_for_granted_refund`), capture on fulfillment, mark as paid, void on cancel, payment events on order timeline |
| F11 | `payment.charge_off_session` for post-purchase upsell |
| F19 | `payment.transaction.*` events (failed-payment journeys, bank transfer reminders via F18) |
| F20 | `order.paid` (via F18) — indirectly |
| F22 | Payment analytics (method mix, failure rates) |
| F23 | Transactions export |

### 2.3 Gateway adapter contract (implemented by F24 connectors in-process and by apps via sync extension points)

Both connector kinds implement the **same logical contract**; for apps each method maps 1:1 to an F04 extension point, for connectors it is an in-process interface `PaymentConnector` declared in the F24 connector definition (`capabilities.payment`).

| Method | App extension point | Purpose |
|---|---|---|
| `list_methods(ctx)` | `payment.list_gateways` | Dynamic methods (e.g. bank list for P24) |
| `initialize_gateway(ctx)` | `payment.gateway_initialize_session` | Client SDK config |
| `initialize_transaction(req)` | `payment.transaction_initialize_session` | Start authorization/charge |
| `process_transaction(req)` | `payment.transaction_process_session` | Continue after customer action |
| `charge(req)` | `payment.transaction_charge_requested` | Capture authorized funds |
| `refund(req)` | `payment.transaction_refund_requested` | Refund |
| `cancel(req)` | `payment.transaction_cancel_requested` | Void authorization |
| `charge_off_session(req)` | `payment.transaction_initialize_session` with `off_session: true` | MIT charge with saved method |
| `list_stored_methods(customer)` | `payment.list_stored_methods` | |
| `delete_stored_method(m)` | `payment.stored_method_delete_requested` | |
| `initialize_tokenization(req)` / `process_tokenization(req)` | `payment.tokenization_initialize_session` / `payment.tokenization_process_session` | Save method without payment |
| `verify_webhook(headers, raw_body)` / `parse_webhook(raw_body)` | — (apps call `transaction.event_report` instead) | Connector-only |
| `fetch_status(txn)` | — (apps report) | Polling for unresolved requests |
| `submit_dispute_evidence(dispute, evidence)` / `accept_dispute(dispute)` | — | Connector-only (if capability) |
| `register_wallet_domain(domain)` | — | Apple Pay / Google Pay domain registration (if capability) |

Request/response shapes: §9.6.

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Gateway config** | A configured payment provider instance in an environment (`pgc_…`) — connector, app or manual — with mode test/live. |
| **Payment method (channel)** | Availability of a gateway's method type (card, blik, p24, paypal, apple_pay, bank_transfer, cod, …) in a channel with rules and sort. |
| **Transaction** | One payment instrument use against a checkout/order (`txn_…`). Holds derived amounts. A checkout/order can have many (split payments, retries, multiple PSPs). |
| **Transaction event** | Immutable fact about a transaction (`txv_…`): request, success, failure, action required, adjustment, chargeback, info. |
| **Authorized amount** | Funds reserved on the payer's instrument not yet captured, canceled or expired. |
| **Charged amount** | Funds captured and currently held by the merchant (net of refunds and chargebacks). |
| **Pending amounts** | Requested operations without a terminal result yet (`authorize_pending`, `charge_pending`, `refund_pending`, `cancel_pending`). |
| **Flow strategy** | `authorization` (reserve now, capture later) or `charge` (capture immediately). Channel default, overridable per gateway/method/request. |
| **Capture trigger** | When authorized funds are captured automatically: manual, on order created, on fulfillment, on full fulfillment. |
| **Granted refund** | F18 decision to refund an amount (`order_refund`); executed by F16 against a transaction. |
| **Offline method** | Payment completed outside a PSP (bank transfer, COD, invoice); recorded by staff or bank/carrier integrations. |
| **Saved payment method** | Tokenized instrument stored at the PSP and referenced by `customer_payment_method` (`cpm_…`). |
| **CIT / MIT** | Customer-initiated vs merchant-initiated transaction (SCA exemption basis for off-session charges). |
| **Dispute** | Chargeback or inquiry raised by the payer's bank (`dsp_…`). |
| **charge_status** | `none | partial | full | overcharged` — charged amount vs amount entitled. |
| **authorize_status** | `none | partial | full` — (authorized + charged) vs amount entitled. |

---

## 4. User stories

### 4.1 Merchant admin
- US-F16-01 I connect Monri (live in production, test in staging); after launch I can add Stripe or PayU; I connect an app gateway for Adyen; I add bank transfer and cash on delivery.
- US-F16-02 Per channel I choose which methods appear, in which order, for which countries/amount ranges/customer groups, and whether we authorize or charge.
- US-F16-03 I capture authorized payments automatically when an order is fulfilled; partial shipments capture partially.
- US-F16-04 I see disputes with evidence deadlines and get alerts 7/3/1 days before.
- US-F16-05 In staging, I cannot accidentally use live credentials.

### 4.2 Order manager / support
- US-F16-10 On an order I see each transaction with its amounts and event timeline and can capture, void or refund with amount validation.
- US-F16-11 I mark a bank-transfer order as paid with the transfer reference and a PDF proof.
- US-F16-12 I retry a refund that is stuck in "pending" and open the transaction in the PSP dashboard.
- US-F16-13 I charge a customer's saved card for an agreed additional amount (with permission).

### 4.3 Shopper
- US-F16-20 I pay by card with 3-D Secure, by BLIK code, by Przelewy24 bank redirect, with Apple Pay/Google Pay/PayPal, or choose bank transfer and see transfer instructions with a reference.
- US-F16-21 If my first payment fails, I can retry with another method without losing my cart.
- US-F16-22 I save my card for faster checkout and can delete it in my account.

### 4.4 Developer / app author
- US-F16-30 I implement a payment app via sync webhooks and report asynchronous results with `transaction.event_report`, idempotently.
- US-F16-31 I receive `payment.transaction.*` webhooks for my ERP.

### 4.5 AI agent via MCP
- US-F16-40 "Which orders from yesterday are authorized but not captured and expire within 48 h?" → `payment_transaction_list` with filters.
- US-F16-41 "Refund 50 PLN on order #1042 for the damaged item" → agent creates an F18 granted refund; F16 executes; destructive tools require confirmation.

---

## 5. Data model

Standard columns per 01 §4. All tables environment-scoped.

### 5.1 `payment_gateway_config` (`pgc`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–100; unique per env | Merchant label ("Stripe EU") |
| `kind` | text | N | | enum(connector\|app\|manual) | |
| `provider_key` | text | N | | ≤ 64; connector: F24 `integration_definition.key` (`monri` (MVP), `stripe`, `adyen`, `payu`, `przelewy24`, `paypal`, `klarna`, `mollie`, …); app: `app:<app identifier>`; manual: `manual` | |
| `integration_connection_id` | uuid | Y | | FK → `integration_connection.id`; required iff kind = connector | Credentials live in F24 (`secret_ref`) |
| `app_id` | uuid | Y | | FK → `app.id`; required iff kind = app | |
| `app_gateway_id` | text | Y | | ≤ 255; required iff kind = app | Gateway identifier declared by the app (one app may expose several) |
| `mode` | text | N | 'test' | enum(test\|live) | §8.14 (T-3) |
| `status` | text | N | 'active' | enum(active\|disabled\|error) | `error` set by health checks / circuit open |
| `status_reason` | text | Y | | ≤ 500 | |
| `supported_method_types` | text[] | N | '{}' | values from §5.1.1 | Declared by connector/app capability or chosen for manual |
| `supported_currencies` | char(3)[] | N | '{}' | empty = all | |
| `capabilities` | jsonb | N | '{}' | schema §5.1.2 | From connector definition / app manifest; read-only for staff |
| `flow_override` | text | Y | | enum(authorization\|charge) | Overrides channel default for this gateway |
| `capture_trigger_override` | text | Y | | enum(manual\|on_order_created\|on_fulfillment\|on_full_fulfillment) | |
| `authorization_validity_hours` | integer | Y | | 1–2 160 | Expected authorization lifetime (cards ~ 168 h, Klarna 672 h); drives expiry warnings |
| `config` | jsonb | N | '{}' | validated by connector JSON schema; ≤ 32 KB; no secrets | e.g. `{ "statement_descriptor": "ACME SHOP", "three_ds": "automatic", "merchant_account": "AcmeEU" }` |
| `webhook_endpoint_token` | text | Y | | 32 chars base62; unique | Path secret of inbound webhook URL (connector only) |
| `webhook_signing_secret_ref` | text | Y | | secret_ref | PSP webhook signing secret (write-only) |
| `manual_settings` | jsonb | Y | | required iff kind = manual; schema §5.1.3 | Offline method settings |
| `health_status` | text | N | 'unknown' | enum(unknown\|healthy\|degraded\|failing) | |
| `last_health_check_at` | timestamptz | Y | | | |
| `last_error` | jsonb | Y | | `{code, message, at}` | |
| `deleted_at` | timestamptz | Y | | | Soft delete (transactions keep reference) |

Indexes: `ux_pgc_name UNIQUE (environment_id, lower(name)) WHERE deleted_at IS NULL`; `ux_pgc_app UNIQUE (environment_id, app_id, app_gateway_id) WHERE kind='app' AND deleted_at IS NULL`; `ux_pgc_webhook_token UNIQUE (webhook_endpoint_token)`.

Inbound webhook URL (connectors): `https://<env api host>/payments/webhooks/{pgc_id}/{webhook_endpoint_token}`.

#### 5.1.1 Method types

`card`, `apple_pay`, `google_pay`, `keks_pay` (Croatian wallet, via Monri), `paycek` (crypto via Monri; settles in fiat), `paypal`, `paypal_pay_later`, `blik`, `przelewy24`, `payu_redirect`, `bank_redirect` (generic pay-by-bank), `ideal`, `bancontact`, `sofort`, `eps`, `giropay`, `sepa_debit`, `klarna`, `afterpay`, `twint`, `mobilepay`, `swish`, `vipps`, `revolut_pay`, `link` (Stripe Link), `cash_app`, `gift_card_external` (PSP-issued gift cards), `bank_transfer` (offline), `cash_on_delivery` (offline), `cash_on_pickup` (offline), `invoice` (offline / net terms), `other_offline`.

#### 5.1.2 `capabilities` JSON

```json
{
  "authorize": true, "charge": true,
  "partial_capture": true, "multiple_captures": true, "capture_exceeding_authorization": false,
  "refund": true, "partial_refund": true, "multiple_refunds": true, "refund_after_days": 180,
  "void": true, "partial_void": false, "incremental_authorization": false,
  "tokenization": true, "off_session": true, "network_tokens": true,
  "express_wallets": ["apple_pay", "google_pay"], "express_shipping_callbacks": true,
  "webhooks": true, "status_polling": true,
  "disputes": { "webhooks": true, "evidence_api": true, "accept_api": true },
  "risk_scores": true,
  "currency_exponent_overrides": { "HUF": 0, "ISK": 0 },
  "max_amount": { "PLN": "1000000.00" },
  "async_methods": ["blik", "przelewy24", "bank_redirect", "sepa_debit"]
}
```

#### 5.1.3 `manual_settings` JSON (offline methods)

```json
{
  "method_type": "bank_transfer",
  "instructions_markdown": "Transfer the amount to the account below within {{due_days}} days, quoting {{payment_reference}}.",
  "bank_account": { "account_holder": "ACME Sp. z o.o.", "iban": "PL61109010140000071219812874", "bic": "WBKPPLPP", "bank_name": "Santander", "currency": "PLN" },
  "payment_reference_template": "ORDER-{order_number}",
  "due_days": 7,
  "allows_unpaid_completion": true,
  "auto_cancel_unpaid": true,
  "reminder_days_before_due": [3, 1]
}
```
`payment_reference_template` placeholders: `{order_number}`, `{order_id_short}` (last 8 of prefixed id), `{checkout_id_short}`, `{customer_id_short}`, `{yyyy}`, `{random6}`; rendered result ≤ 35 chars (SEPA remittance limit), `[A-Za-z0-9/-?:().,'+ ]`. `iban` validated (mod-97) and BIC format. COD: `{ "method_type": "cash_on_delivery", "instructions_markdown": "Pay the courier on delivery.", "allows_unpaid_completion": true }`. Invoice/net terms: `{ "method_type": "invoice", "due_days": 30, "allows_unpaid_completion": true }`.

### 5.2 `channel_payment_method`

Purpose: availability & ordering of a gateway method in a channel. API id prefix: `cpy` (NEW, see §17).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `channel_id` | uuid | N | | FK → `channel.id` ON DELETE CASCADE | |
| `gateway_config_id` | uuid | N | | FK → `payment_gateway_config.id` | |
| `method_type` | text | N | | ∈ gateway `supported_method_types` | |
| `display_name` [T] | text | N | | 1–100 | Shopper-facing ("BLIK", "Credit or debit card") |
| `description` [T] | text | Y | | ≤ 500 | |
| `instructions` [T] | jsonb | Y | | rich text; offline methods | Overrides gateway `instructions_markdown` per channel |
| `icon_asset_id` | uuid | Y | | FK → `asset.id` | |
| `is_enabled` | boolean | N | true | | |
| `sort` | integer | N | 0 | | Ascending |
| `is_default` | boolean | N | false | ≤ 1 per channel | Preselected method |
| `countries` | char(2)[] | N | '{}' | ⊆ channel countries; empty = all | Billing (or shipping when no billing) country rule |
| `excluded_countries` | char(2)[] | N | '{}' | | |
| `min_amount` | numeric(19,4) | Y | | ≥ 0 | Applies to amount due |
| `max_amount` | numeric(19,4) | Y | | > min | |
| `customer_group_ids` | uuid[] | N | '{}' | FK → `customer_group.id` | Only these groups (empty = everyone) |
| `excluded_customer_group_ids` | uuid[] | N | '{}' | | |
| `allow_guest` | boolean | N | true | | false ⇒ only authenticated customers (e.g. invoice) |
| `requires_shipping_country_match` | boolean | N | false | | e.g. COD only when shipping country ∈ countries |
| `delivery_kinds` | text[] | N | '{}' | subset of (shipping, click_and_collect, pickup_point); empty = all | e.g. cash_on_pickup only for click_and_collect |
| `requires_billing_address` | boolean | N | false | | Drives F15 `require_billing_address = when_payment_requires` |
| `allows_unpaid_completion` | boolean | N | false | true only for offline methods | Checkout may complete before funds arrive (F15 §8.8 step 5) |
| `flow_override` | text | Y | | enum(authorization\|charge) | Highest-precedence override |
| `express_enabled` | boolean | N | false | method ∈ express_wallets of gateway | Show as express button (PDP/cart) |
| `save_method_mode` | text | N | 'off' | enum(off\|optional\|always_for_customers) | Tokenization offering |
| `max_attempts_per_checkout` | smallint | N | 5 | 1–20 | Failed attempts before the method is hidden for that checkout |

Indexes: `ux_cpm_channel_method UNIQUE (environment_id, channel_id, gateway_config_id, method_type)`; `ix_cpm_channel_sort (environment_id, channel_id, is_enabled, sort)`.

### 5.3 `channel_payment_method_translation` — NEW — not in registry

Per 01 §12: `(environment_id, channel_payment_method_id, locale, display_name, description, instructions, updated_at, translated_by enum(human|machine), status enum(draft|published), source_hash)`, PK `(channel_payment_method_id, locale)`.

### 5.4 `channel_payment_settings`

1:1 channel (created with channel).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `channel_id` | uuid | N | | PK; FK → `channel.id` ON DELETE CASCADE | |
| `environment_id` | uuid | N | | | |
| `default_flow` | text | N | 'charge' | enum(authorization\|charge) | Default transaction flow strategy passed to gateways |
| `capture_trigger` | text | N | 'on_order_created' | enum(manual\|on_order_created\|on_fulfillment\|on_full_fulfillment) | Auto-capture of authorized transactions |
| `capture_delay_minutes` | integer | N | 0 | 0–10 080 | Delay after trigger (e.g. fraud review window) |
| `partial_capture_on_partial_fulfillment` | boolean | N | true | requires gateway capability | Capture proportional amount per fulfillment (§8.6) |
| `capture_shipping_with` | text | N | 'first_fulfillment' | enum(first_fulfillment\|last_fulfillment) | |
| `authorization_expiry_warning_hours` | integer | N | 24 | 1–168 | Alert before `authorization_expires_at` |
| `auto_capture_before_expiry` | boolean | N | false | | At warning time, capture the outstanding authorized amount (capped at the order's uncaptured entitled amount) for orders not cancelled, instead of letting the authorization lapse |
| `release_funds_for_unfinished_checkouts` | boolean | N | true | | §8.9 |
| `checkout_ttl_before_releasing_funds_hours` | integer | N | 6 | 1–720 | Inactivity before void/refund of payments on checkouts that never completed |
| `release_funds_cutoff_at` | timestamptz | Y | | | Only checkouts created after this |
| `void_on_order_cancel` | boolean | N | true | | Cancel remaining authorizations when F18 cancels an order |
| `refund_on_order_cancel` | text | N | 'manual' | enum(manual\|automatic) | Charged funds on cancel: create granted refund automatically (F18) or leave to staff |
| `auto_refund_overcharge` | boolean | N | false | | Automatically refund overcharged amount after order completion (newest transaction first) |
| `allow_mark_as_paid` | boolean | N | true | | Staff may mark orders paid manually |
| `require_proof_for_mark_as_paid` | boolean | N | false | | Proof asset required |
| `max_payment_attempts_per_checkout` | smallint | N | 10 | 1–50 | Across all methods; then F15 captcha/risk |
| `fraud_check` | text | N | 'off' | enum(off\|before_authorization\|after_authorization) | F24 fraud connector hook |
| `fraud_connection_id` | uuid | Y | | FK → `integration_connection.id` (category fraud) | |
| `risk_hold_threshold` | numeric(5,2) | Y | | 0–100 | Score ≥ ⇒ event with `recommendation: hold` (F18 holds order) |
| `risk_block_threshold` | numeric(5,2) | Y | | > hold | Score ≥ ⇒ before_authorization: block; after: recommend cancel+void |
| `dispute_alert_days` | smallint[] | N | '{7,3,1}' | each 1–30 | Evidence deadline alerts |
| `allow_test_gateways_in_production` | boolean | N | false | production env only | §8.14 |
| `version` | integer | N | 1 | | |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by_type` / `updated_by_id` | actor_ref | Y | | | |

### 5.5 `payment_transaction` (`txn`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | `metadata` (public: readable by storefront for own checkout/order), `private_metadata` |
| `checkout_id` | uuid | Y | | FK → `checkout.id` ON DELETE SET NULL | Checkout it was created for |
| `order_id` | uuid | Y | | FK → `sales_order.id` | Set at creation for order payments, or on checkout completion (reassign) |
| `channel_id` | uuid | N | | FK → `channel.id` | |
| `customer_id` | uuid | Y | | FK → `customer.id` ON DELETE SET NULL | Denormalized |
| `gateway_config_id` | uuid | N | | FK → `payment_gateway_config.id` | |
| `kind` | text | N | | enum(connector\|app\|manual) | Copied from gateway |
| `app_id` | uuid | Y | | FK → `app.id` | Owner app (app gateways or app-created transactions) |
| `channel_payment_method_id` | uuid | Y | | FK → `channel_payment_method.id` ON DELETE SET NULL | |
| `method_type` | text | N | | §5.1.1 | |
| `name` | text | N | | ≤ 255 | Display ("Visa •••• 4242", "BLIK", "Bank transfer") |
| `message` | text | Y | | ≤ 1 000 | Last human message from PSP/app |
| `psp_reference` | text | Y | | ≤ 512; unique per gateway when not null | PSP payment id (PaymentIntent, PSP order id) |
| `merchant_reference` | text | N | | ≤ 128 | Our reference sent to PSP (`txn_…`) |
| `payment_reference` | text | Y | | ≤ 35 | Offline transfer reference (rendered §5.1.3) |
| `payment_due_at` | timestamptz | Y | | | Offline: due date (mirrored to F18 order) |
| `currency` | char(3) | N | | = checkout/order currency | |
| `flow` | text | N | | enum(authorization\|charge) | Effective flow requested |
| `is_test` | boolean | N | | = gateway mode test | |
| `initiated_by` | text | N | 'customer' | enum(customer\|merchant\|system) | CIT/MIT |
| `is_off_session` | boolean | N | false | | MIT charge with saved method |
| `requested_amount` | numeric(19,4) | N | | > 0 (0 allowed only for tokenization-only) | Amount of the initialize request |
| `authorized_amount` | numeric(19,4) | N | 0 | ≥ 0 | Derived §8.2 |
| `authorize_pending_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `charged_amount` | numeric(19,4) | N | 0 | ≥ 0 | Net captured (after refunds & chargebacks) |
| `charge_pending_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `refunded_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `refund_pending_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `canceled_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `cancel_pending_amount` | numeric(19,4) | N | 0 | ≥ 0 | |
| `chargeback_amount` | numeric(19,4) | N | 0 | ≥ 0 | Net lost to chargebacks |
| `captured_total_amount` | numeric(19,4) | N | 0 | | Σ charge_success (gross captured, never decreases) |
| `psp_fee_amount` | numeric(19,4) | Y | | | Passthrough when reported |
| `state` | text | N | 'initiated' | enum(initiated\|action_required\|pending\|authorized\|partially_charged\|charged\|partially_refunded\|refunded\|canceled\|failed\|expired\|chargeback) | Derived display state §8.3 |
| `available_actions` | text[] | N | '{}' | ⊆ {charge, refund, cancel} | Derived §8.4 (app may restrict via `transaction.update`) |
| `restricted_actions` | text[] | Y | | ⊆ {charge, refund, cancel} | The app's restriction from `transaction.update`; null = none. §8.4 intersects with it |
| `method_details` | jsonb | N | '{}' | schema §5.5.1 | |
| `customer_payment_method_id` | uuid | Y | | FK → `customer_payment_method.id` ON DELETE SET NULL | Saved method used or created |
| `store_payment_method` | text | N | 'none' | enum(none\|on_session\|off_session) | Requested tokenization |
| `authorization_expires_at` | timestamptz | Y | | | First authorization success + validity |
| `external_url` | text | Y | | https | Link to PSP dashboard |
| `risk_score` | numeric(5,2) | Y | | 0–100 | Normalized |
| `risk_level` | text | Y | | enum(normal\|elevated\|highest\|unknown) | |
| `risk_provider` | text | Y | | | `psp` or connector key |
| `risk_details` | jsonb | Y | | ≤ 8 KB | Rules fired, recommendation |
| `idempotency_key` | text | Y | | ≤ 255; unique per env | Storefront/app key for initialize |
| `return_url` | text | Y | | https; allow-listed (channel origins + the channel's F30 checkout hosts, 03 C-26 c) | Redirect back URL |
| `customer_ip_address` | inet | Y | | | Purged after 180 days |
| `last_event_at` | timestamptz | Y | | | |
| `attention_required` | boolean | N | false | | Stuck pending > 24 h, anomaly, dispute open |
| `reason` | text | Y | | ≤ 500 | Manual transactions: why created |
| `proof_asset_id` | uuid | Y | | FK → `asset.id` | Mark-as-paid proof |

Check: `checkout_id IS NOT NULL OR order_id IS NOT NULL`.

Indexes: `ix_txn_checkout (environment_id, checkout_id)`; `ix_txn_order (environment_id, order_id)`; `ux_txn_psp_ref UNIQUE (environment_id, gateway_config_id, psp_reference) WHERE psp_reference IS NOT NULL`; `ux_txn_idem UNIQUE (environment_id, idempotency_key) WHERE idempotency_key IS NOT NULL`; `ix_txn_state (environment_id, state, created_at)`; `ix_txn_auth_expiry (environment_id, authorization_expires_at) WHERE authorized_amount > 0`; `ix_txn_attention (environment_id) WHERE attention_required`; `ix_txn_payment_ref (environment_id, payment_reference)`.

#### 5.5.1 `method_details` JSON

```json
{
  "type": "card",
  "card": { "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2028, "funding": "credit", "country": "PL", "wallet": "apple_pay", "three_ds": { "version": "2.2", "result": "authenticated", "liability_shift": true }, "network_token": true },
  "blik": { "alias_used": false },
  "bank": { "name": "mBank", "bic": "BREXPLPW", "iban_last4": "2874" },
  "paypal": { "payer_id": "ABCD1234", "payer_email_hash": "sha256:…" },
  "klarna": { "payment_method_category": "pay_later" },
  "offline": { "payment_reference": "ORDER-1042", "due_at": "2026-12-09T23:59:59+01:00", "instructions_rendered": "…" },
  "holder_name": "A. Kowalska"
}
```
Only the sub-object matching `type` is present. Never contains PAN, CVV, full IBAN or raw PSP payloads. `holder_name` is PII (erased on GDPR erasure).

### 5.6 `payment_transaction_event` (`txv`)

Immutable (insert-only; no updates/deletes except GDPR redaction of `message` PII). Retention 10 years (financial record). Not partitioned: the dedupe indexes `ux_txv_psp_event` and `ux_txv_report_dedupe` must be unique across all months, which a monthly partitioned table cannot enforce (decided in F16.2; revisit with a separate dedupe table if volume requires partitioning).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | Also the outgoing idempotency key toward PSPs for request events |
| `environment_id` | uuid | N | | | |
| `transaction_id` | uuid | N | | FK → `payment_transaction.id` | |
| `type` | text | N | | enum §5.6.1 | |
| `amount` | numeric(19,4) | Y | | ≥ 0; required for amount-bearing types | |
| `currency` | char(3) | N | | = transaction currency | |
| `psp_reference` | text | Y | | ≤ 512 | PSP reference of this operation (capture id, refund id) — used to match request ↔ result |
| `psp_event_id` | text | Y | | ≤ 255 | PSP webhook event id (dedupe) |
| `related_event_id` | uuid | Y | | FK → `payment_transaction_event.id` | Request this result answers (when known) |
| `occurred_at` | timestamptz | N | | | PSP timestamp (or now) |
| `created_at` | timestamptz | N | now() | | Received/recorded at |
| `source` | text | N | | enum(storefront_session\|psp_webhook\|app_report\|staff\|system\|poll\|import\|psp_response) | `psp_response` (F16.4): the PSP's own answer to a connector call (initialize, process, capture, refund, void) |
| `created_by_type` / `created_by_id` | actor_ref | N | | | user / app / customer / system |
| `message` | text | Y | | ≤ 1 000 | |
| `failure_code` | text | Y | | enum §5.6.2 | For *_failure |
| `failure_detail` | text | Y | | ≤ 255 | PSP decline code (e.g. `insufficient_funds`, `05`) |
| `action` | jsonb | Y | | for *_action_required: `{ type: redirect\|three_ds\|sdk\|qr\|display_info\|app_push, url?, data? }` | Client action (expires) |
| `external_url` | text | Y | | | |
| `granted_refund_id` | uuid | Y | | FK → `order_refund.id` | Refund request/result linkage |
| `dispute_id` | uuid | Y | | FK → `payment_dispute.id` | Chargeback linkage |
| `fee_amount` | numeric(19,4) | Y | | | PSP fee for this operation |
| `risk` | jsonb | Y | | `{score, level, provider, details}` | Risk info (authorization results) |
| `info_code` | text | Y | | ≤ 64 | For `info` events (e.g. `session_initialized`, `status_poll_no_change`, `amount_mismatch`, `reference_rendered`, `customer_returned`) |
| `integration_log_id` | uuid | Y | | FK → `integration_log.id` (F24) | Redacted raw request/response |
| `is_amount_anomaly` | boolean | N | false | | Recompute clamped values (§8.2) |

Indexes: `ix_txv_txn (environment_id, transaction_id, created_at)`; `ux_txv_psp_event UNIQUE (environment_id, transaction_id, psp_event_id) WHERE psp_event_id IS NOT NULL`; `ux_txv_report_dedupe UNIQUE (environment_id, transaction_id, type, psp_reference, amount) WHERE psp_reference IS NOT NULL AND source IN ('app_report','psp_webhook','poll','psp_response') AND type NOT IN ('info')` (a connector's answer and the PSP's callback for the same operation dedupe here: Monri reports payments under the order number, F24 §9.9.1); `ix_txv_refund (environment_id, granted_refund_id)`.

#### 5.6.1 Event types (complete)

| Type | Family | Amount | Effect (§8.2) | Typical source |
|---|---|---|---|---|
| `authorization_request` | authorization | requested | + authorize_pending until matched | system (initialize) |
| `authorization_action_required` | authorization | requested | keeps authorize_pending; `action` for client | gateway response |
| `authorization_success` | authorization | authorized | + authorized | gateway / webhook |
| `authorization_failure` | authorization | requested | resolves pending | gateway / webhook |
| `authorization_adjustment` | authorization | new total | sets authorized total (incremental auth, partial approval) | webhook / app |
| `authorization_expired` | authorization | expired remainder | − authorized | webhook / system (validity passed) |
| `charge_request` | charge | requested | + charge_pending | system / staff |
| `charge_action_required` | charge | requested | keeps charge_pending (async methods, offline awaiting payment) | gateway |
| `charge_success` | charge | captured | + charged (− authorized if authorized flow) | gateway / webhook / staff (mark paid) |
| `charge_failure` | charge | requested | resolves pending | gateway / webhook |
| `charge_back` | charge | disputed amount lost | − charged, + chargeback | webhook (dispute lost / funds withdrawn) |
| `charge_back_reversal` | charge | amount returned | + charged, − chargeback | webhook (dispute won) |
| `refund_request` | refund | requested | + refund_pending | staff / F18 / system |
| `refund_success` | refund | refunded | + refunded, − charged | gateway / webhook / staff (manual) |
| `refund_failure` | refund | requested | resolves pending | gateway / webhook |
| `refund_reverse` | refund | reversed | − refunded, + charged (refund bounced) | webhook |
| `cancel_request` | cancel | requested remainder | + cancel_pending | staff / system |
| `cancel_success` | cancel | canceled | + canceled, − authorized | gateway / webhook |
| `cancel_failure` | cancel | requested | resolves pending | gateway |
| `info` | — | optional | none (audit/timeline only) | any |

#### 5.6.2 Failure codes

`declined`, `insufficient_funds`, `expired_instrument`, `invalid_instrument`, `authentication_required`, `authentication_failed`, `fraud_suspected`, `risk_blocked`, `limit_exceeded`, `canceled_by_customer`, `timeout`, `extension_failed`, `invalid_request`, `not_supported`, `already_captured`, `already_refunded`, `amount_too_large`, `authorization_expired`, `processing_error`, `provider_unavailable`, `other`.

### 5.7 `customer_payment_method` (`cpm`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `customer_id` | uuid | N | | FK → `customer.id` ON DELETE CASCADE | |
| `gateway_config_id` | uuid | N | | FK → `payment_gateway_config.id` | |
| `psp_customer_reference` | text | Y | | ≤ 255 | PSP customer id (e.g. `cus_…` at Stripe) |
| `psp_method_token_enc` | bytea | N | | encrypted (envelope KMS); never returned via API | PSP payment-method/token id |
| `method_type` | text | N | | §5.1.1 | |
| `display` | jsonb | N | '{}' | `{ brand, last4, exp_month, exp_year, funding, wallet, bank_name, iban_last4, email_masked }` | Shown to customer & staff |
| `fingerprint` | text | Y | | PSP fingerprint (dedupe) | |
| `name` | text | Y | | ≤ 64 | Customer nickname |
| `usage` | text | N | 'on_session' | enum(on_session\|off_session) | off_session = merchant may charge without customer present |
| `mandate_reference` | text | Y | | | SEPA / MIT mandate id |
| `mandate_accepted_at` | timestamptz | Y | | | |
| `mandate_ip_address` | inet | Y | | | Proof |
| `mandate_text_version` | text | Y | | | |
| `is_default` | boolean | N | false | ≤ 1 per customer & gateway | |
| `status` | text | N | 'active' | enum(pending\|active\|expired\|requires_reauth\|revoked) | `pending` during tokenization session |
| `expires_at` | date | Y | | | From card expiry |
| `last_used_at` | timestamptz | Y | | | |
| `created_via_transaction_id` | uuid | Y | | FK → `payment_transaction.id` | |
| `source` | text | N | 'checkout' | enum(checkout\|tokenization\|import\|app) | |

Indexes: `ix_cpm_customer (environment_id, customer_id, status)`; `ux_cpm_fingerprint UNIQUE (environment_id, customer_id, gateway_config_id, fingerprint) WHERE fingerprint IS NOT NULL AND status IN ('active','requires_reauth')`. Max 20 active methods per customer.

### 5.8 `payment_dispute` (`dsp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `transaction_id` | uuid | N | | FK → `payment_transaction.id` | |
| `order_id` | uuid | Y | | FK → `sales_order.id` | Denormalized |
| `gateway_config_id` | uuid | N | | FK | |
| `psp_dispute_reference` | text | N | | unique per gateway | |
| `kind` | text | N | 'chargeback' | enum(inquiry\|chargeback\|pre_arbitration\|arbitration\|retrieval_request) | |
| `amount` | numeric(19,4) | N | | > 0 | Disputed amount |
| `currency` | char(3) | N | | | |
| `fee_amount` | numeric(19,4) | Y | | | Dispute fee |
| `reason` | text | N | 'general' | enum(fraudulent\|product_not_received\|product_unacceptable\|duplicate\|subscription_canceled\|credit_not_processed\|unrecognized\|incorrect_amount\|general\|other) | Normalized |
| `reason_code` | text | Y | | ≤ 32 | Network code (e.g. Visa 10.4) |
| `network` | text | Y | | | visa, mastercard, … |
| `status` | text | N | 'needs_response' | enum(warning_needs_response\|warning_under_review\|warning_closed\|needs_response\|under_review\|won\|lost\|accepted\|expired) | §7.4 |
| `evidence_due_at` | timestamptz | Y | | | |
| `evidence` | jsonb | N | '{}' | schema §5.8.1 | Draft/submitted evidence |
| `evidence_submitted_at` | timestamptz | Y | | | |
| `funds_withdrawn` | boolean | N | false | | PSP debited the amount (charge_back event emitted) |
| `opened_at` | timestamptz | N | | | |
| `closed_at` | timestamptz | Y | | | |
| `assigned_user_id` | uuid | Y | | FK → `user_account.id` | Owner |
| `notes` | text | Y | | ≤ 5 000 | Internal |
| `last_alerted_days` | smallint | Y | | | Last deadline alert sent (dedupe) |

Indexes: `ux_dispute_ref UNIQUE (environment_id, gateway_config_id, psp_dispute_reference)`; `ix_dispute_status_due (environment_id, status, evidence_due_at)`; `ix_dispute_order (environment_id, order_id)`.

#### 5.8.1 Evidence JSON

```json
{
  "product_description": "Wool coat, size M",
  "customer_name": "Anna Kowalska", "customer_email": "anna@example.com", "billing_address": "…",
  "customer_communication": "Emails attached; customer confirmed receipt on 2026-11-20.",
  "shipping": { "carrier": "DPD", "tracking_number": "0000123", "shipped_at": "2026-11-15", "delivered_at": "2026-11-17", "address": "…" },
  "refund_policy_text": "…", "refund_refusal_explanation": "…",
  "cancellation_policy_text": null, "duplicate_charge_explanation": null,
  "uncategorized_text": null,
  "files": [ { "asset_id": "ast_…", "kind": "receipt|customer_communication|shipping_documentation|refund_policy|other" } ]
}
```
Auto-prefill from F18 order (customer, addresses, lines) and F17 tracking (shipping block).

### 5.9 `payment_webhook_receipt` — NEW — not in registry

Purpose: idempotent inbox for inbound PSP webhooks (connector gateways). Retention 90 days (payload 30 days).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `gateway_config_id` | uuid | N | | FK | |
| `psp_event_id` | text | N | | ≤ 255 (if PSP sends none: sha256 of raw body) | |
| `psp_event_type` | text | Y | | ≤ 128 | e.g. `payment_intent.succeeded` |
| `received_at` | timestamptz | N | now() | | |
| `signature_valid` | boolean | N | | | Invalid ones are stored only as metric + `integration_log`, not here |
| `status` | text | N | 'received' | enum(received\|processed\|ignored\|deferred\|failed) | |
| `attempts` | smallint | N | 0 | | Processing attempts |
| `next_attempt_at` | timestamptz | Y | | | For deferred/failed |
| `error` | text | Y | | | |
| `payload_enc` | text | Y | | sealed with the platform secret vault (`enc:v1:`), `{raw_body_base64, event}`; ≤ 512 KB; purged after 30 d | Raw body and the normalized event, for reprocessing |
| `related_transaction_id` | uuid | Y | | FK → `payment_transaction.id` | |
| `processed_at` | timestamptz | Y | | | |

Indexes: `ux_webhook_receipt UNIQUE (environment_id, gateway_config_id, psp_event_id)`; `ix_webhook_receipt_pending (status, next_attempt_at) WHERE status IN ('received','deferred','failed')`.

### 5.10 ER diagram

```mermaid
erDiagram
    integration_connection |o--o{ payment_gateway_config : "credentials (connector)"
    app |o--o{ payment_gateway_config : "app gateway"
    payment_gateway_config ||--o{ channel_payment_method : "offered in"
    channel ||--o{ channel_payment_method : "methods"
    channel_payment_method ||--o{ channel_payment_method_translation : "i18n"
    channel ||--|| channel_payment_settings : "settings"
    payment_gateway_config ||--o{ payment_transaction : "processes"
    checkout |o--o{ payment_transaction : "pays"
    sales_order |o--o{ payment_transaction : "pays"
    payment_transaction ||--o{ payment_transaction_event : "event log"
    order_refund |o--o{ payment_transaction_event : "executed by"
    customer ||--o{ customer_payment_method : "saved"
    payment_gateway_config ||--o{ customer_payment_method : "token at"
    customer_payment_method |o--o{ payment_transaction : "used by"
    payment_transaction ||--o{ payment_dispute : "disputed"
    payment_dispute |o--o{ payment_transaction_event : "chargeback events"
    payment_gateway_config ||--o{ payment_webhook_receipt : "inbound"
```

---

## 6. Business rules & invariants

### 6.1 Configuration
- **BR-F16-01** In non-production environments every gateway must have `mode = test`; creating/updating to `live` fails with `LIVE_MODE_NOT_ALLOWED`. Connectors additionally validate credentials against the mode (e.g. Stripe `sk_live_` keys rejected in test, `sk_test_` rejected in live) → `CREDENTIALS_MODE_MISMATCH`.
- **BR-F16-02** In production, test-mode gateways can be offered in channels only when `allow_test_gateways_in_production = true` (per channel); resulting orders are flagged `is_test` (F18) and excluded from analytics (F22).
- **BR-F16-03** A `channel_payment_method` requires: gateway `status = active`, method type ∈ gateway `supported_method_types`, channel currency ∈ `supported_currencies` (or empty), countries ⊆ channel countries.
- **BR-F16-04** Disabling/deleting a gateway hides its methods immediately; existing transactions remain operable (capture/refund) while the connection/app still works; deletion is soft and blocked (`DEPENDENCY`) while transactions have `authorized_amount > 0` or pending amounts.
- **BR-F16-05** Manual gateways (`kind = manual`) have exactly one method type and capabilities `{charge: true (record), refund: true (record), authorize: false}`.

### 6.2 Transactions
- **BR-F16-10** Transaction currency = checkout/order currency; amounts must be representable in the currency's minor units (gateway exponent overrides apply) → `AMOUNT_PRECISION_INVALID`.
- **BR-F16-11** Amount fields on `payment_transaction` are **derived** exclusively from events (§8.2); no API writes them directly. Apps change amounts only via `transaction.event_report` (or `transaction.create` with initial events).
- **BR-F16-12** Initialize amount: default = remaining due = `amount_due − Σ(authorized + charged + authorize_pending + charge_pending)` over the target's transactions; requested amount must be > 0 and ≤ remaining due unless the caller has `payments:write` (staff/app) and passes `allow_overpayment = true` → else `AMOUNT_EXCEEDS_DUE`.
- **BR-F16-13** Checkout payments require a checkout in status `active` with no blocking problems other than payment ones (F15 `prepare_for_payment`); otherwise `CHECKOUT_NOT_READY_FOR_PAYMENT` with problems.
- **BR-F16-14** Order payments (pay-later links, unpaid orders, draft orders) allowed when order not cancelled and `charge_status ∈ (none, partial)`.
- **BR-F16-15** Max failed attempts per checkout (`max_payment_attempts_per_checkout`) and per method (`max_attempts_per_checkout`) → `PAYMENT_ATTEMPTS_EXCEEDED`.
- **BR-F16-16** Initialize is idempotent per `idempotency_key` (required from storefront SDKs; if missing, derived `sha256(target_id, gateway, method, amount, client_key?)` with 10-minute window).
- **BR-F16-17** Capture amount ≤ `authorized_amount` (unless `capture_exceeding_authorization` capability, ≤ 115 % or PSP rule); partial capture only with capability; second capture only with `multiple_captures` (otherwise a partial capture releases the remainder — event `cancel_success` reported by PSP or synthesized `info` + recompute per capability flag `partial_capture_releases_remainder`).
- **BR-F16-18** Refund amount ≤ `charged_amount − refund_pending_amount`; partial/multiple per capabilities; refunds after `refund_after_days` → `REFUND_WINDOW_EXPIRED` (staff may record manual refund instead).
- **BR-F16-19** Cancel (void) only when `authorized_amount > 0` and capability `void`; partial void only with `partial_void`.
- **BR-F16-20** Every staff/app money action requires an `Idempotency-Key`; the request event id is the idempotency key sent to the PSP; retries reuse it.
- **BR-F16-21** Events are immutable. Corrections are new events (e.g. `refund_reverse`, `charge_back_reversal`, `authorization_adjustment`).
- **BR-F16-22** Duplicate reports are ignored (unique constraints §5.6) and return the existing event (`already_processed: true`).
- **BR-F16-23** A transaction belongs to at most one order; reassigning from checkout to order happens once at completion (`payment.transactions_reassign_to_order`).

### 6.3 Status computation
- **BR-F16-25** `charge_status` / `authorize_status` of checkouts and orders are computed only by §8.5 and recomputed after every event on any of their transactions and after any change of the entitled amount (F15 amount due, F18 totals/granted refunds).
- **BR-F16-26** Pending amounts never count as paid. Offline transactions with `charge_action_required` count only for completion sufficiency (F15 BR) — not for `charge_status`.

### 6.4 Offline & manual
- **BR-F16-30** Offline methods create a transaction with `flow = charge` and a `charge_action_required` event carrying `action.type = display_info` (instructions, reference, due date); `charge_pending_amount = requested_amount` until marked paid or canceled.
- **BR-F16-31** Mark as paid (`transaction.mark_as_paid` / F18 `order.mark_as_paid`) creates a `charge_success` (source staff) for the given amount (default outstanding), with `payment_reference` and optional proof; requires `payments:mark_as_paid` and `allow_mark_as_paid`; proof required when configured.
- **BR-F16-32** Unpaid offline orders: F18 owns reminders and expiry using `payment_due_at`; on order expiry/cancel F16 records `cancel_success` for the pending offline amount (no PSP call).

### 6.5 Saved methods & off-session
- **BR-F16-35** Saved methods exist only for registered customers (not guest profiles); tokens are stored encrypted and never returned.
- **BR-F16-36** Off-session charges require `usage = off_session`, a stored mandate/consent (`mandate_accepted_at`), permission `payments:charge_off_session` (staff/app) or an internal caller (F11 upsell within 30 min of the original order with explicit shopper click). Result `authentication_required` must be surfaced to the caller (on-session fallback).
- **BR-F16-37** Deleting a saved method calls the PSP delete (fail-closed); local status `revoked`.
- **BR-F16-38** Customer merge re-points saved methods; duplicates by fingerprint keep the most recently used.

### 6.6 Disputes & risk
- **BR-F16-40** Dispute webhooks create/update `payment_dispute`; `funds_withdrawn` transitions emit `charge_back` (once per dispute) and wins with returned funds emit `charge_back_reversal`.
- **BR-F16-41** Evidence can be submitted once (PSP rule); after submission the evidence is read-only.
- **BR-F16-42** Risk ≥ `risk_block_threshold` with `fraud_check = before_authorization` blocks initialize (`PAYMENT_DECLINED_RISK`, event `authorization_failure` with `risk_blocked`).

### 6.7 Security & compliance
- **BR-F16-45** No API accepts or stores PAN/CVV: any string field (`data`, metadata, messages) containing a Luhn-valid 13–19 digit sequence is rejected with `PAN_NOT_ALLOWED` (storefront & admin), and such payloads are never logged. Single spaces or dashes may split the sequence only in card grouping (groups of 4 with a shorter last group, or 4-6-5 / 4-6-4), so digit runs inside UUIDs and other ids never match. Identifier fields are not scanned: `idempotency_key` and keys named `id`, `ids`, `token` or ending in `_id`, `_ids`, `_token`.
- **BR-F16-46** Webhook endpoints verify signatures before any processing; invalid → 401 and metric; no state change.
- **BR-F16-47** Storefront can read only transactions of its own checkout/order (by checkout access rules F15 BR-F15-12 or order token/customer).

---

## 7. State machines

### 7.1 Transaction display state (derived, §8.3)

```mermaid
stateDiagram-v2
    [*] --> initiated : transaction_initialize (request event)
    initiated --> action_required : *_action_required (redirect/3DS/BLIK push/offline instructions)
    initiated --> pending : request sent, no terminal result (async)
    action_required --> pending : customer completed action (process)
    initiated --> authorized : authorization_success
    pending --> authorized : authorization_success
    initiated --> charged : charge_success (charge flow)
    pending --> charged : charge_success
    action_required --> charged : charge_success (async webhook / mark as paid)
    initiated --> failed : *_failure
    pending --> failed : *_failure
    action_required --> failed : failure / expired action
    authorized --> partially_charged : partial capture (remainder authorized)
    authorized --> charged : full capture
    authorized --> canceled : cancel_success (void)
    authorized --> expired : authorization_expired
    partially_charged --> charged : remaining captured
    partially_charged --> partially_refunded : refund_success
    charged --> partially_refunded : refund_success (partial)
    charged --> refunded : refund_success (full)
    partially_refunded --> refunded : refund_success (rest)
    charged --> chargeback : charge_back
    partially_refunded --> chargeback : charge_back
    chargeback --> charged : charge_back_reversal
    refunded --> partially_refunded : refund_reverse
```

### 7.2 Refund request lifecycle (per request event)

```mermaid
stateDiagram-v2
    [*] --> requested : refund_request (F18 granted refund / staff)
    requested --> succeeded : refund_success (sync response or webhook)
    requested --> failed : refund_failure
    requested --> stuck : no result after 24 h → attention_required + poll
    stuck --> succeeded : late webhook / poll / staff records manual result
    stuck --> failed : poll / staff
    succeeded --> reversed : refund_reverse
    failed --> requested : retry (new request event, same granted refund)
```

### 7.3 Saved payment method

```mermaid
stateDiagram-v2
    [*] --> pending : tokenization session started
    pending --> active : tokenization success / stored from checkout payment
    pending --> [*] : failure / abandoned (deleted after 24 h)
    active --> requires_reauth : PSP signals mandate/SCA re-auth needed
    requires_reauth --> active : on-session payment with method
    active --> expired : expiry date passed
    active --> revoked : customer/staff delete · PSP detached · customer erased
    expired --> revoked : cleanup
```

### 7.4 Dispute

```mermaid
stateDiagram-v2
    [*] --> warning_needs_response : inquiry opened
    [*] --> needs_response : chargeback opened
    warning_needs_response --> warning_under_review : evidence submitted
    warning_needs_response --> warning_closed : inquiry closed (no chargeback)
    warning_under_review --> warning_closed
    warning_needs_response --> needs_response : escalated to chargeback
    needs_response --> under_review : evidence submitted
    needs_response --> accepted : merchant accepts
    needs_response --> lost : deadline passed without evidence (expired→lost)
    under_review --> won
    under_review --> lost
    won --> [*]
    lost --> [*]
    accepted --> [*]
    warning_closed --> [*]
```

### 7.5 Webhook receipt

```mermaid
stateDiagram-v2
    [*] --> received : signature valid, stored
    received --> processed : events appended / transaction updated
    received --> deferred : transaction not found yet (retry 1, 5, 15, 60 min … up to 24 h)
    deferred --> processed
    deferred --> ignored : unknown after 24 h (alert)
    received --> failed : processing error (retry with backoff ×5)
    failed --> processed
    failed --> ignored : staff marks ignored
```

---

## 8. Algorithms & computations

### 8.1 Available payment methods

```
payment.available_methods(target):     # target = checkout or order
  ch = target.channel; amount = remaining_due(target); country = billing.country ?? shipping.country ?? channel.default_country
  M = channel_payment_method where channel = ch and is_enabled order by sort
  M = filter(M, m ->
        gateway(m).status == active
        and (gateway(m).mode == live or env non-production or settings.allow_test_gateways_in_production)
        and target.currency ∈ gateway.supported_currencies (or empty)
        and (m.countries empty or country ∈ m.countries) and country ∉ m.excluded_countries
        and (!m.requires_shipping_country_match or shipping.country ∈ m.countries)
        and (m.min_amount null or amount ≥ m.min_amount) and (m.max_amount null or amount ≤ m.max_amount)
        and (m.customer_group_ids empty or customer.groups ∩ m.customer_group_ids ≠ ∅) and customer.groups ∩ m.excluded_customer_group_ids = ∅
        and (m.allow_guest or target.customer_id)
        and (m.delivery_kinds empty or target.delivery.kind ∈ m.delivery_kinds)
        and failed_attempts(target, m) < m.max_attempts_per_checkout
        and (!m.allows_unpaid_completion or target is checkout or order unpaid))
  # app gateways may contribute dynamic methods/options (bank lists)
  for g in app gateways with methods in M: opts = F04 'payment.list_gateways' (chain, 5 s, cache 1 min, fail-open) → attach `options`
  excluded = F04 chain 'checkout.filter_payment_methods' (fail-open)
  return M − excluded with { id (cpy_…), gateway: {id, name, kind}, method_type, display_name, description, icon_url,
                             is_default, express_enabled, save_method_mode, saved_methods (for customer), options }
```

### 8.2 Transaction amount recomputation (event-sourced, order-independent)

```
recompute_amounts(txn):
  E = events(txn) excluding type 'info'
  # 1. pending: request events not resolved
  terminal_families = { authorization: [authorization_success, authorization_failure],
                        charge: [charge_success, charge_failure], refund: [refund_success, refund_failure],
                        cancel: [cancel_success, cancel_failure] }
  resolved(R) = ∃ T ∈ E with family(T)=family(R), T.type ∈ terminal_families[family], and
                (T.related_event_id == R.id or (T.psp_reference not null and T.psp_reference == R.psp_reference)
                 or (R.psp_reference null and T.created_at ≥ R.created_at and T.amount == R.amount and unmatched(T)))
               # greedy matching by time when references missing; each T matches at most one R
  # offline cancel (BR-F16-32, F16.6): a cancel_success whose related_event_id is a charge_request also resolves that
  # request (the money never arrived; no PSP call); it counts in canceled like any cancel_success
  authorize_pending = Σ R.amount for R ∈ authorization_request ∪ authorization_action_required (latest per request) not resolved
  charge_pending    = Σ R.amount for R ∈ charge_request ∪ charge_action_required not resolved
  refund_pending    = Σ R.amount for R ∈ refund_request not resolved
  cancel_pending    = Σ R.amount for R ∈ cancel_request not resolved
  (action_required events answer their own request: an action_required event shares psp_reference/related id with the request
   and keeps it pending; it never adds a second pending amount)

  # 2. authorization total (adjustments are absolute and ordered by PSP time)
  A_succ = authorization_success events ; A_adj = authorization_adjustment events
  if A_adj empty: auth_total = Σ A_succ.amount
  else: last = max_by(occurred_at, created_at) of A_adj; auth_total = last.amount + Σ A_succ.amount where occurred_at > last.occurred_at
  # 3. sums
  captured   = Σ charge_success.amount
  refunded   = Σ refund_success.amount − Σ refund_reverse.amount
  canceled   = Σ cancel_success.amount
  expired    = Σ authorization_expired.amount
  chargeback = Σ charge_back.amount − Σ charge_back_reversal.amount
  consumes_auth = auth_total > 0                   # charges in an authorization flow draw down the authorization
  authorized = consumes_auth ? auth_total − captured − canceled − expired : 0
  charged    = captured − refunded − chargeback
  # 4. clamp & anomalies
  for x in (authorized, charged, refunded, canceled, chargeback): if x < 0 → x = 0; mark anomaly (info event amount_mismatch, attention_required = true)
  if consumes_auth and captured > auth_total and !capabilities.capture_exceeding_authorization: anomaly
  update txn amounts, captured_total_amount = captured, refunded_amount = max(refunded,0), canceled_amount, chargeback_amount
  txn.state = derive_state(txn, E) (§8.3); txn.available_actions = derive_actions(txn) (§8.4)
  txn.authorization_expires_at = first authorization_success.occurred_at + (gateway.authorization_validity_hours ?? method default) if authorized > 0
  txn.last_event_at = max(created_at)
```
Because amounts are sums over the full event set, the result is independent of arrival order; only adjustments depend on `occurred_at`, which is the PSP's timestamp. Late duplicates are rejected by unique indexes before recompute.

**Worked example** (authorization flow, 300.00 PLN):

| # | Event | amount | authorized | charged | refunded | pending (a/c/r) |
|---|---|---|---|---|---|---|
| 1 | authorization_request | 300 | 0 | 0 | 0 | 300/0/0 |
| 2 | authorization_success | 300 | 300 | 0 | 0 | 0/0/0 |
| 3 | charge_request (fulfillment 1) | 120 | 300 | 0 | 0 | 0/120/0 |
| 4 | charge_success | 120 | 180 | 120 | 0 | 0/0/0 |
| 5 | charge_request (fulfillment 2) | 180 | 180 | 120 | 0 | 0/180/0 |
| 6 | charge_success | 180 | 0 | 300 | 0 | 0/0/0 |
| 7 | refund_request (granted refund) | 50 | 0 | 300 | 0 | 0/0/50 |
| 8 | refund_success | 50 | 0 | 250 | 50 | 0/0/0 |

### 8.3 Display state derivation

```
derive_state(t, E):
  last_family_event = latest non-info event
  if t.chargeback_amount > 0 and t.charged_amount == 0: return chargeback
  if t.refunded_amount > 0: return (t.charged_amount == 0 and t.authorized_amount == 0) ? refunded : partially_refunded
  if t.charged_amount > 0: return t.authorized_amount > 0 ? partially_charged : charged
  if t.authorized_amount > 0: return authorized
  if t.canceled_amount > 0 and t.authorized_amount == 0: return canceled
  if any authorization_expired and nothing else: return expired
  if pending amounts > 0: return (last unresolved request has *_action_required) ? action_required : pending
  if last terminal is *_failure: return failed
  return initiated
```

### 8.4 Available actions

```
derive_actions(t):
  caps = gateway(t).capabilities ; A = []
  if t.authorized_amount > 0 and t.charge_pending_amount < t.authorized_amount and (caps.charge or t.kind == manual): A += charge
  if t.authorized_amount > 0 and t.cancel_pending_amount == 0 and caps.void: A += cancel
  if t.kind == manual and t.charge_pending_amount > 0: A += cancel               # cancel awaiting offline payment
  if t.charged_amount − t.refund_pending_amount > 0 and (caps.refund or t.kind == manual)
     and (caps.refund_after_days null or now − first charge ≤ refund_after_days): A += refund
  if app restricted actions via transaction.update(available_actions): A = A ∩ app_actions
  return A
```

### 8.5 Checkout & order payment statuses

```
compute_statuses(entitled, txns):          # pure; entitled ≥ 0, same currency
  charged    = Σ t.charged_amount
  authorized = Σ t.authorized_amount
  pending_any = Σ (t.authorize_pending + t.charge_pending)
  # charge status
  if entitled == 0: charge_status = (charged > 0) ? overcharged : full
  elif charged == 0: charge_status = none
  elif charged < entitled: charge_status = partial
  elif charged == entitled: charge_status = full
  else: charge_status = overcharged
  # authorize status (authorized-or-charged coverage)
  covered = charged + authorized
  if entitled == 0: authorize_status = full
  elif covered == 0: authorize_status = none
  elif covered < entitled: authorize_status = partial
  else: authorize_status = full
  return { charge_status, authorize_status, charged, authorized, pending: pending_any,
           balance: charged + authorized − entitled }      # negative = still to pay, positive = surplus

entitled(checkout) = checkout.amount_due_amount                                   # F15: total_gross − gift cards − store credit
entitled(order)    = max(0, order.total_gross_amount − order.gift_card_applied_amount − order.store_credit_applied_amount
                            − order.total_granted_refund_to_payments_amount)       # F18 fields (§17 Q3)
txns(order) = transactions where order_id = order (incl. reassigned checkout transactions), excluding is_test when order is live (never mixed)
```
`total_granted_refund_to_payments_amount` = Σ F18 granted refunds whose destination is an original payment transaction (refunds to store credit/gift card do not reduce the entitled amount because the merchant keeps the charged funds).

After every recompute F16 calls `checkout.on_payment_status_changed` (F15) or `order.on_payment_status_changed(order_id, statuses)` (F18). F18 owns `sales_order.charge_status/authorize_status` columns and emits `order.paid` when `charge_status` reaches `full` (02 §4) and `order.fully_authorized` as applicable.

### 8.6 Capture policies

```
effective_flow(target, method) = method.flow_override ?? gateway.flow_override ?? channel_payment_settings.default_flow
effective_trigger(txn) = gateway.capture_trigger_override ?? settings.capture_trigger

on order.created(order) [F18 event]:
  for t in authorized txns of order: if trigger(t) == on_order_created: schedule capture(t, amount = min(t.authorized, uncaptured_entitled(order)), delay)
on order.fulfillment.created / fulfilled (F18):
  if trigger == on_fulfillment:
     amt = settings.partial_capture_on_partial_fulfillment and caps.partial_capture
           ? fulfillment_value(f) (+ shipping if capture_shipping_with = first_fulfillment and first fulfillment) − already captured share
           : full authorized remainder (on first fulfillment)
  if trigger == on_full_fulfillment and order.status == fulfilled: capture remainder
  allocate amt across authorized transactions (oldest first, respecting multiple_captures)
fulfillment_value(f) = Σ over f.lines (order_line.unit_price_gross × qty) − allocated order discounts for those units (from order_discount allocations) − tenders share
                       (tenders consumed first: gift card/store credit share ∝ line value; rounding per 01 §6.1)
on order.cancelled: if settings.void_on_order_cancel: cancel(t) for authorized; charged → per refund_on_order_cancel (F18 creates granted refund when automatic)

capture(t, amount, actor, idempotency_key):
  validate BR-F16-17 ; R = append charge_request(amount, source, actor)
  resp = adapter.charge({transaction: t, amount, idempotency_key: R.id})      # connector or app 'payment.transaction_charge_requested'
  on immediate result → append charge_success/charge_failure (related_event_id = R.id, psp_reference)
  on timeout/deferred → stays pending; poll (§8.11)
  recompute ; notify
```

### 8.7 Session flow (checkout or order)

```
payment.gateway_initialize(target, gateways: [{id: pgc_…, data?}], amount?):
  for each g: (connector) adapter.initialize_gateway({target summary, amount, currency, data}) | (app) 'payment.gateway_initialize_session'
              → { gateway_id, data: client config (publishable key, merchant id, supported networks, paypal client id, ...) , errors[] }
  no persistence (info event not created — no transaction yet)

payment.transaction_initialize(target, input{ payment_method_id (cpy_…) | gateway_id+method_type, amount?, flow?, store_payment_method?,
                                             customer_payment_method_id?, data (≤ 32 KB), return_url, idempotency_key }):
  validate target (BR-F16-13/14), method availability (§8.1), attempts (BR-F16-15), PAN guard (BR-F16-45)
  if checkout: F15.checkout.prepare_for_payment(checkout, amount) → amount_due, problems (blocking ⇒ error)
  amount = input.amount ?? remaining_due ; validate BR-F16-12
  if settings.fraud_check == before_authorization: r = fraud_assess(target, method) ; if r.score ≥ block → record failure txn, error PAYMENT_DECLINED_RISK
  BEGIN: t = insert payment_transaction(… requested_amount = amount, flow, idempotency_key, merchant_reference = txn id …)
         R = append (flow == authorization ? authorization_request : charge_request)(amount, source=storefront_session) COMMIT
  if gateway.kind == manual:                                       # offline
      ref = render(payment_reference_template) (order context if order target; for checkout: rendered again at reassign)
      append charge_action_required(amount, action = {type: display_info, data: {instructions (rendered markdown), bank_account, payment_reference: ref, due_at}})
      t.payment_reference = ref; t.payment_due_at = now + due_days
      return { transaction: t, action: display_info, data }
  req = build_initialize_request(t, R, target, input)              # §9.6
  resp = adapter.initialize_transaction(req)  (timeout 20 s)
  apply_response(t, R, resp):
     map resp.result → event type (AUTHORIZATION_SUCCESS → authorization_success, CHARGE_ACTION_REQUIRED → charge_action_required,
                                    AUTHORIZATION_REQUEST/CHARGE_REQUEST → leave pending, *_FAILURE → *_failure)
     t.psp_reference = resp.psp_reference ; method_details, risk, external_url, stored method (§8.10)
  recompute ; notify target
  return { transaction (storefront shape), event: {type, message}, action: resp.action, data: resp.data (client-facing) }
  on timeout: R stays pending; return { transaction, pending: true, retry_with: payment.transaction_process } and poll (§8.11)
  on extension failure (app): append failure (extension_failed) ; error EXTENSION_FAILED

payment.transaction_process(transaction_id, data):        # after redirect / 3DS / BLIK confirmation / wallet confirmation
  ensure t belongs to caller's target; t has unresolved request; PAN guard
  resp = adapter.process_transaction({transaction: t, data, idempotency_key: R.id + ':process:' + n})
  apply_response(…) ; return same shape
```

**Method-specific notes (built-in connectors)**

| Method / PSP | Initialize result | Customer action | Final result source |
|---|---|---|---|
| Card (Monri WebPay Components) — **MVP** | `authorization_action_required` / `charge_action_required` with `action.type = sdk` (Monri Components config; card fields hosted by Monri inside the page) | Card entry in Monri fields; 3-D Secure in Monri's lightbox | `process` with the Components result + Monri callback (F24 §9.9.1) |
| Card (Monri WebPay Redirect) — fallback | `*_action_required` with `redirect` to Monri's payment form | Monri form incl. 3DS → `return_url` | Monri callback; `process` on return |
| Card instalments (Monri) | as card; `data.installments` = number chosen by the shopper (offered per card/bank as Monri allows) | Monri fields / form | as card; one transaction for the full amount (the bank splits it) |
| Card (Stripe/Adyen) | `*_ACTION_REQUIRED` (3DS) or success | `three_ds` via PSP SDK | process response + webhook |
| BLIK (PayU/P24/Stripe) | `charge_request` pending (6-digit code in `data`) | Approve in bank app (`app_push`) | webhook (typically < 60 s); storefront polls `checkout.get` |
| Przelewy24 / PayU redirect / pay-by-bank | `charge_action_required` with `redirect` url | Bank redirect → `return_url` | webhook (P24 also requires server `verify` call inside connector before reporting success) |
| PayPal | `authorization/charge_action_required` with approve url / popup data | Approve | `process` captures (or authorizes) + webhook |
| Apple Pay / Google Pay | Token in `data` → success or 3DS | Wallet sheet (express §F15 8.13) | response + webhook |
| Klarna | `authorization_action_required` (widget) | Klarna flow | authorization_success; capture on fulfillment (validity ~28 days) |
| SEPA Direct Debit | `charge_request` pending (mandate in `data`) | none | webhook after 2–14 business days |

### 8.8 Refunds requested by F18

```
payment.refund_for_granted_refund(order_refund_id, transaction_id?, amount?, actor, idempotency_key):
  gr = F18.order_refund(order_refund_id) ; amount = amount ?? gr.amount_remaining_to_execute
  T = transaction_id ? [t] : refundable transactions of order ordered by (method preference: same gateway as charge, newest first)
  plan = split amount across T by available refundable (charged − refund_pending), largest-first, respecting multiple_refunds caps
  if Σ available < amount → error AMOUNT_GREATER_THAN_AVAILABLE {available}
  for (t, a) in plan:
     R = append refund_request(a, granted_refund_id = gr.id)
     resp = adapter.refund({transaction: t, amount: a, idempotency_key: R.id, reason: gr.reason})
     apply result (refund_success / refund_failure / pending)
  recompute ; notify F18 (order.on_payment_status_changed + order.refund_execution_updated(gr.id, {succeeded, pending, failed}))
manual refund (cash/bank returned outside PSP): payment.transaction_record_refund(transaction_id, amount, granted_refund_id?, reference, proof?)
  → append refund_success(source=staff)  (requires payments:refund)
```
F18 marks `order_refund.status` from F16 results (`pending` → `success`/`failure`) via the `payment.transaction.refunded` / `refund_failed` events or the direct callback.

### 8.9 Release funds for unfinished checkouts

```
job every 15 min (per env):
  for checkout c with transactions where c.status ∈ (active, expired)  and c.order_id is null
        and c.last_activity_at < now − settings(c.channel).checkout_ttl_before_releasing_funds_hours
        and (release_funds_cutoff_at null or c.created_at ≥ cutoff) and release_funds_for_unfinished_checkouts:
     for t in transactions(c) not attached to an order:
        if t.authorized_amount > 0 and caps.void: cancel(t, actor = system:release_funds)
        if t.charged_amount > 0: refund(t, t.charged_amount, actor = system:release_funds)   # refund_request with reason 'checkout_not_completed'
        if t.kind == manual and t.charge_pending_amount > 0: append cancel_success(pending amount)
        on failure: attention_required = true; staff_notification "Payment on checkout chk_… could not be released"
  F15 purge waits until no unreleased amounts remain (F15 §8.12)
```
`payment.release_checkout_funds(checkout_id)` (called by F15 on expiry) runs the same logic immediately if the TTL already elapsed; otherwise no-op (job handles later).

**Build notes (implementation, F16.7)**

- Job `payments.release_funds` every 15 minutes (cross-env reason `payment_release_funds`): candidates are checkouts with transactions not attached to an order, not manual, with no cancel or refund pending and an open authorization or an unrefunded charge. The checkout's facts (status, `order_id`, `last_activity_at`, `created_at`) come from F15 through `PaymentTargets.checkout` (new optional fields `orderId`, `lastActivityAt`, `createdAt`), so F16 does not read F15's tables.
- Released when the checkout is `active` or `expired`, has no order, the channel has `release_funds_for_unfinished_checkouts`, `last_activity_at` is older than `checkout_ttl_before_releasing_funds_hours` and the checkout was created at or after `release_funds_cutoff_at`: authorizations get a `cancel` request, unrefunded charges a `refund` request with reason `checkout_not_completed`, as the system actor. A failure or a refused request flags the transaction (`release_failed`, `attention_required`). Manual transactions stay with F16.6.
- F15's expiry (job and `checkout.expire`) calls `release_checkout_funds` through the `CheckoutPayments.releaseFunds` port; it acts only once the TTL has passed.
- Not yet: the staff notification of a failed release (F25), and holding the F15 purge until released amounts settle (the purge already keeps checkouts with authorized or charged payments).

### 8.10 Saved methods, tokenization & off-session

```
store from payment: if t.store_payment_method != none and customer registered and resp.stored_payment_method:
   upsert customer_payment_method by (customer, gateway, fingerprint) { token_enc, display, usage = t.store_payment_method,
       mandate_* (from request: shopper consent text version, ip, time), status active, created_via_transaction_id = t }
   emit payment.method.saved
tokenization (no payment): payment.tokenization_initialize(gateway, customer, method_type, usage, data) → pending cpm + client data
   payment.tokenization_process(cpm_id, data) → active / failed
list (storefront 🔒 / admin): local active methods ∪ (app gateways: 'payment.list_stored_methods' fail-open → reconcile: unknown remote ids added, missing local ids → status revoked)
pay with saved method: transaction_initialize(customer_payment_method_id) → request carries token (decrypted only in the adapter call)
charge_off_session(order_id, cpm_id, amount, reason ∈ {post_purchase_upsell, subscription, staff_adjustment}, idempotency_key, actor):
   require BR-F16-36 ; t = transaction(initiated_by = merchant, is_off_session = true, flow = charge unless gateway requires auth)
   resp = adapter.charge_off_session({… mit_reason, original_network_transaction_id (from first CIT transaction's method_details) })
   result authentication_required → charge_failure(failure_code = authentication_required) ; caller gets AUTHENTICATION_REQUIRED + `on_session_retry` data
```

### 8.11 PSP webhooks, polling & out-of-order handling

```
POST /payments/webhooks/{pgc_id}/{token}:
  g = gateway by id; constant-time compare token → else 404
  if g.status == disabled: still process (late events must land) but metric
  if !adapter.verify_webhook(headers, raw_body, secret(g)) → 401, metric payment_webhook_invalid_signature, F24 integration_log (redacted)
  parsed = adapter.parse_webhook(raw_body)  → [NormalizedPspEvent]
  for e in parsed: insert payment_webhook_receipt(psp_event_id = e.id) ON CONFLICT DO NOTHING
  respond 200 within 2 s (processing async)

NormalizedPspEvent = { id, type: authorization_success|…|dispute_opened|dispute_updated|dispute_closed|method_saved|method_detached|info,
                       psp_reference, operation_reference (capture/refund id), merchant_reference (txn id), amount, currency,
                       occurred_at, method_details?, risk?, fee?, dispute?, message?, failure_code? }

process(receipt) [worker, ordered per gateway+psp_reference via queue key]:
  for e in parsed:
    t = txn by (gateway, e.psp_reference) ?? txn by merchant_reference
    if !t:
       if e.merchant_reference resolves to a checkout/order of this env (PSP-initiated payment, e.g. PayPal capture via button)
          → create transaction (source psp_webhook) then continue
       else → receipt.status = deferred (retry schedule 1, 5, 15, 60 min, then hourly up to 24 h) ; stop
    if e.currency != t.currency → info(amount_mismatch), attention_required, skip amount event
    if e.type starts with dispute_ → upsert_dispute(t, e) (§8.12)
    else append event (dedupe by psp_event_id or (type, operation_reference/psp_reference, amount)); related_event_id = matching request by operation reference
  recompute(t) ; notify ; receipt.status = processed
  errors → failed with backoff 1, 5, 30, 120, 600 min (×5) then alert

Out-of-order rules:
  • success before request (webhook faster than API response): request appended later gets matched by psp_reference → not pending
  • failure arriving after success for the same operation reference: both kept; success wins for amounts (terminal already matched); info(conflicting_result) + attention
  • refund_success before charge_success recorded: charged clamps at 0 temporarily (anomaly), resolves when charge event arrives (recompute is order-independent)
  • authorization_adjustment uses PSP occurred_at ordering

Polling (connectors with status_polling):
  for request events unresolved after 1, 5, 15, 60 min, then every 6 h up to 7 days:
     r = adapter.fetch_status(t, R) → append terminal event (source poll) or info(status_poll_no_change)
  after 24 h unresolved: t.attention_required = true ; staff notification
App gateways: unresolved after 24 h → attention_required; staff can "Request status" (calls app via 'payment.transaction_process_session' with data {status_check: true}) or record result manually (payments:write + reason).
```

**As built in F16.4 (Monri first):**
- The endpoint is an infrastructure route registered on Fastify with its own raw-body parser (signatures are computed over the exact bytes), like the media host (04 §8 rule 1). Unknown gateway or token → 404; `verify_webhook` false → 401 and `payment.webhook.verification_failed` (at most one per gateway and minute, per API instance); verified events are stored as receipts (`ON CONFLICT DO NOTHING`) and processed right away, before the 200 answer; the job `payments.webhook_inbox` (every minute) retries `deferred` and `failed` receipts on the schedules above.
- A connector call that fails without a result (F24 error other than `TIMEOUT`) records `*_failure` with the F16 failure code of the error (`provider_unavailable`, `processing_error`, …) and answers `GATEWAY_ERROR`; `TIMEOUT` leaves the request pending. Connector results are events with `source = psp_response`, `created_by_type = system`.
- The job `payments.status_poll` (every minute) polls unresolved requests of connector gateways with `get_transaction` (F24 §9.6.2) on the §8.11 schedule; an answer without a result is `info(status_poll_no_change)` linked to the request. After 24 h any unresolved request (connector or app) records `info(request_unresolved)`, sets `attention_required` and notifies staff (`PaymentStaffNotifier`, F25).
- `attention_required` set this way clears on the next recompute of the transaction (the next ledger event).

### 8.12 Disputes

```
upsert_dispute(t, e):
  d = dispute by (gateway, e.dispute.psp_reference) or create (status from e, amount, reason normalization, evidence_due_at, opened_at)
  apply status transition (§7.4); if transition illegal (late/out-of-order) → keep the state with later PSP timestamp
  if e.dispute.funds_withdrawn and !d.funds_withdrawn: d.funds_withdrawn = true; append charge_back(amount = d.amount, dispute_id)
  if e.dispute.status == won and d.funds_withdrawn and funds returned: append charge_back_reversal(amount)
  prefill evidence on creation from F18/F17 (order lines, addresses, tracking) — draft only
  emit payment.dispute.opened / updated / closed
deadline alerts (daily 08:00 store tz):
  for d in (needs_response, warning_needs_response) with evidence_due_at:
     days = ceil((evidence_due_at − now)/1 day)
     if days ∈ settings.dispute_alert_days and d.last_alerted_days != days:
        F25 staff_notification (assigned user or role Order manager), emit payment.dispute.evidence_due_soon {days_left}
        d.last_alerted_days = days
submit_evidence(d, evidence) [payments:disputes]: validate required fields per reason (e.g. product_not_received → shipping block);
  connector.submit_dispute_evidence (files uploaded from F09 assets) → status under_review ; evidence_submitted_at
accept(d): connector.accept_dispute → status accepted (charge_back already/now recorded)
```

### 8.13 Fraud & risk

```
risk passthrough: adapter results/webhooks with risk → t.risk_* (normalized: PSP levels normal/elevated/highest; score 0–100)
fraud connector (F24, category fraud), settings.fraud_check:
  before_authorization: in transaction_initialize (before PSP call): r = F24.integration.invoke(fraud_connection, 'assess', {checkout snapshot, customer, device data from `data.device`, ip})
  after_authorization: on authorization_success/charge_success of an order-bound or checkout-bound txn → assess async (≤ 30 s)
  result {score, decision: accept|review|reject, reasons[]} → t.risk_*; info event (info_code 'risk_assessed', risk)
  emit payment.transaction.risk_assessed {transaction_id, checkout_id, order_id, score, level, decision, recommendation:
         score ≥ block ? 'cancel' : score ≥ hold ? 'hold' : 'none'}
  F18 consumes: recommendation hold → order on hold (F18 feature); cancel → staff alert (auto-cancel optional in F18)
```

### 8.14 Test mode enforcement (01 T-3)

```
on gateway create/update:
  env = environment(type)
  if env.type != production and mode == live → LIVE_MODE_NOT_ALLOWED
  adapter.validate_credentials(connection, mode) → CREDENTIALS_MODE_MISMATCH | CREDENTIALS_INVALID
  manual gateways: mode reflects env (test in non-production) — orders still flagged is_test
on environment clone (F02 → staging): cloned gateways forced to mode test, connections cleared (credentials not cloned), status disabled
storefront responses include `is_test: true` for test gateways; dashboard shows "TEST" badges and a banner on orders paid in test mode
```

### 8.15 Reconciliation (v1 scope decision)

**Decision:** v1 ships (a) PSP fee/net passthrough (`fee_amount` on events, `psp_fee_amount` on transactions) where connectors report it; (b) **Transactions report** (Admin op `payment_transaction.report`: sums by day × gateway × method × currency for authorized, captured, refunded, chargebacks, fees; CSV/XLSX via F23); (c) **Anomaly checks** (daily job): transactions pending > 24 h, amount anomalies, charged checkouts without orders after TTL, orders `overcharged` > 3 days, test transactions on live orders, refund requests without result; surfaced in an "Attention" tab. **PSP payout reconciliation** (matching settlement/payout files to transactions) is **deferred to v2** (§17).

### 8.16 Currencies & minor units

```
exponent(currency, gateway) = gateway.capabilities.currency_exponent_overrides[currency] ?? currency.decimals
to_minor(amount, cur, g): v = amount × 10^exponent; if v != floor(v) → AMOUNT_PRECISION_INVALID; return int(v)
from_minor(v, cur, g) = v / 10^exponent  (stored numeric(19,4))
examples: PLN 12.34 → 1234 ; JPY 1200 → 1200 ; KWD 1.234 → 1234 ; HUF 1500.00 with override 0 → 1500 (1500.50 → AMOUNT_PRECISION_INVALID)
```

### 8.17 Timeouts & retries toward PSPs/apps

| Operation | Timeout | Automatic retries | On timeout |
|---|---|---|---|
| initialize / process (interactive) | 20 s (connector: connect 5 s + read 15 s) | none (shopper-driven) | request pending; poll; storefront shows "processing" |
| charge / refund / cancel (staff, system) | 20 s | 2 retries (1 s, 5 s) on network errors / 5xx with the **same** idempotency key | pending; poll; staff "Retry" re-sends same key |
| off-session charge | 20 s | 1 retry same key | pending; caller informed `PAYMENT_PENDING` |
| gateway_initialize | 10 s | none | per-gateway error, others returned |
| list stored methods | 5 s | none | fail-open (local list) |
| webhook processing | n/a | inbox backoff (§8.11) | |
App gateways follow F04 circuit breaker; when open, initialize fails fast with `EXTENSION_FAILED` and staff actions are deferred (request remains pending, retried when circuit half-opens).

---

## 9. API

### 9.1 Transaction representation

```json
{
  "id": "txn_9Lm3…",
  "checkout_id": "chk_…", "order_id": "ord_…", "channel_id": "chn_PL",
  "gateway": { "id": "pgc_…", "name": "PayU", "kind": "connector", "provider_key": "payu", "mode": "live" },
  "payment_method": { "id": "cpy_…", "method_type": "blik", "display_name": "BLIK" },
  "name": "BLIK", "message": "Payment confirmed",
  "psp_reference": "PAYU-8KX2…", "payment_reference": null, "payment_due_at": null,
  "currency": "PLN", "flow": "charge", "is_test": false, "initiated_by": "customer",
  "amounts": {
    "requested": "249.99",
    "authorized": "0.00", "authorize_pending": "0.00",
    "charged": "249.99", "charge_pending": "0.00",
    "refunded": "0.00", "refund_pending": "0.00",
    "canceled": "0.00", "cancel_pending": "0.00",
    "chargeback": "0.00", "captured_total": "249.99", "psp_fee": "3.12"
  },
  "state": "charged",
  "available_actions": ["refund"],
  "method_details": { "type": "blik", "blik": { "alias_used": false } },
  "risk": { "score": 12.0, "level": "normal", "provider": "psp" },
  "authorization_expires_at": null,
  "external_url": "https://merch-prod.snd.payu.com/…",
  "attention_required": false,
  "events": [
    { "id": "txv_…", "type": "charge_request", "amount": "249.99", "occurred_at": "…", "source": "storefront_session" },
    { "id": "txv_…", "type": "charge_success", "amount": "249.99", "psp_reference": "PAYU-8KX2…", "occurred_at": "…", "source": "psp_webhook" }
  ],
  "metadata": {}, "private_metadata": {},
  "created_at": "…", "updated_at": "…"
}
```
Storefront shape omits `private_metadata`, `risk`, `external_url`, `psp_fee`, event `source`/actor details.

### 9.2 Storefront operations

Access: publishable key + checkout access (F15 BR-F15-12) or order access (F18 order token / customer token).

| Operation | Input | Output | Errors |
|---|---|---|---|
| `payment.methods_list` | `checkout_id` \| `order_id`, `locale?` | available methods §8.1 (with saved methods for authenticated customer) | NOT_FOUND, ORDER_NOT_PAYABLE |
| `payment.gateway_initialize` | target, `gateways: [{id, data?}]`, `amount?` | `[{ gateway_id, data, errors[] }]` | GATEWAY_NOT_AVAILABLE |
| `payment.transaction_initialize` | target, `payment_method_id` (cpy) or (`gateway_id`, `method_type`), `amount?`, `store_payment_method?` (none/on_session/off_session; requires customer), `customer_payment_method_id?`, `data?` (≤ 32 KB), `return_url?` (allow-listed origins of channel), `idempotency_key`* | `{ transaction, event: {type, message}, action: {type, url?, data?} \| null, data (client), pending: bool }` | CHECKOUT_NOT_READY_FOR_PAYMENT {problems}, AMOUNT_EXCEEDS_DUE, AMOUNT_PRECISION_INVALID, PAYMENT_METHOD_NOT_AVAILABLE, PAYMENT_ATTEMPTS_EXCEEDED, PAYMENT_DECLINED_RISK, PAN_NOT_ALLOWED, EXTENSION_FAILED, GATEWAY_ERROR {failure_code, message} |
| `payment.transaction_process` | `transaction_id`, `data?` | same as initialize | TRANSACTION_NOT_PROCESSABLE, EXTENSION_FAILED |
| `payment.transaction_get` | `transaction_id` | Transaction (storefront shape) | NOT_FOUND |
| `payment.transactions_list` | target | Transactions | |
| `customer.payment_methods_list` 🔒 | `channel`, `gateway_id?` | saved methods `[{id, method_type, display, name, is_default, usage, status, gateway}]` | IMPERSONATION_FORBIDDEN |
| `customer.payment_method_delete` 🔒 | `id` | `{ deleted }` | GATEWAY_ERROR, IMPERSONATION_FORBIDDEN |
| `customer.payment_method_set_default` 🔒 | `id` | method | |
| `customer.payment_method_rename` 🔒 | `id`, `name` | method | |
| `payment.tokenization_initialize` 🔒 | `gateway_id`, `method_type`, `usage`, `data?`, `mandate_consent: {text_version, accepted: true}` | `{ customer_payment_method_id, data, action? }` | TOKENIZATION_NOT_SUPPORTED |
| `payment.tokenization_process` 🔒 | `customer_payment_method_id`, `data` | method (active) | TOKENIZATION_FAILED |

**Storefront flow (reference)**

```
1. methods = payment.methods_list(checkout)
2. cfg = payment.gateway_initialize(checkout, [selected gateway])          # mount hosted fields / wallet buttons
3. r = payment.transaction_initialize(checkout, method, idempotency_key = uuid per attempt, data = PSP SDK payload)
4. if r.action.type == redirect → navigate; on return_url → payment.transaction_process(txn, query data)
   if r.action.type == three_ds/sdk → PSP SDK handles → payment.transaction_process(txn, sdk result)
   if r.action.type == display_info (offline) → show instructions
   if r.pending → poll checkout.get (payment.charge_status) every 2–3 s ≤ 60 s
5. checkout.complete(checkout)   (or rely on auto-completion, F15 §8.9)
```

Notes (F16.3):
- `payment.transaction_process`, `payment.transaction_get` and `payment.transactions_list` take the target (`checkout_id` | `order_id`) as well: the target is the storefront access check (BR-F16-47), and a transaction of another target is NOT_FOUND. Paths: `POST /payment/gateway-initialize`, `POST /payment/transaction-initialize`, `POST /payment/transaction-process`, `GET /payment/transactions/{transaction_id}`, `GET /payment/transactions`.
- `idempotency_key` is optional on the API: without it the key is derived (BR-F16-16) as `derived:` + sha256(target, gateway, method type, amount, 10-minute window). A repeat with the same key and the same target, method and amount replays the stored transaction without calling the app; anything else is DUPLICATE_PAYMENT_ATTEMPT (409).
- Order of checks in `transaction_initialize`: PAN guard, target, method, minor units, idempotency replay, BR-F16-13/14, attempts (BR-F16-15, PAYMENT_ATTEMPTS_EXCEEDED before PAYMENT_METHOD_NOT_AVAILABLE), §8.1, remaining due (BR-F16-12). Attempts count failed transactions of the target: all methods against `max_payment_attempts_per_checkout`, one method against its `max_attempts_per_checkout`.
- Results the app answers with are stored as events with `source = app_report` (actor: the app), so a later `transaction.event_report` of the same result is a duplicate (BR-F16-22). A `*_FAILURE` result commits the failure and answers GATEWAY_ERROR {failure_code, message, transaction_id}. A response without a known `result` or with a malformed amount is an extension failure (`EXTENSION_FAILED`, reason `invalid_response`); like any app error it appends `*_failure` with `failure_code = extension_failed` before answering (the failure commits).
- The extension call runs inside the operation's database transaction (deviation from 06 TN-10 until F04 provides out-of-transaction extension calls); the 20 s timeout bounds the lock time.
- Manual gateways (F16.6) always use `flow = charge` (BR-F16-30) and answer without calling anything: `event.type = charge_action_required`, `action = {type: display_info, data: {method_type, instructions, channel_instructions, bank_account, payment_reference, due_at, amount, currency}}` (`data` repeats `action.data`), `pending = false`. `instructions` is the gateway's `instructions_markdown` with `{{payment_reference}}`, `{{due_days}}`, `{{due_date}}`, `{{amount}}`, `{{currency}}`, `{{account_holder}}`, `{{iban}}`, `{{bic}}`, `{{bank_name}}` filled in; `channel_instructions` is the channel method's (translated) `instructions` as stored. For a checkout, `{order_number}` renders as the last 8 characters of the checkout id until `transactions_reassign_to_order` renders the reference again (with `payment_due_at` counted from completion and an `info` event `reference_rendered`). Connector gateways answered {reason: `connector_not_available`} until F16.4. `fraud_check = before_authorization` (BR-F16-42) is not applied yet (F16.10). `gateway_initialize` reports per-gateway errors in `errors` (`GATEWAY_NOT_AVAILABLE` when the gateway offers no available method to the target, `EXTENSION_FAILED`) and never fails as a whole.
- The PAN guard (BR-F16-45) walks every string, number and key of the input except the values of identifier keys; the error names the field (`data.card.number`) and never carries the value. Before this rule, a random idempotency key whose digit groups happened to pass Luhn was refused.
- Charge, refund and cancel requested are an in-process service for F16.5 and §8.8 (`PaymentActions.request`): BR-F16-17/18/19 checks (ACTION_NOT_AVAILABLE, AMOUNT_EXCEEDS_AUTHORIZED, PARTIAL_CAPTURE_NOT_SUPPORTED, AMOUNT_GREATER_THAN_AVAILABLE), the request event, then the app call with the request id as idempotency key and §8.17 retries on errors. A null `result`, a timeout or exhausted retries leave the request pending.

### 9.3 Admin operations — configuration

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `payment_gateway.list` / `.get` | filter kind, provider, mode, status | Gateway (secrets masked) | `payments:read` | — | — |
| `payment_gateway.create` | name, kind, provider_key, integration_connection_id \| app_id+app_gateway_id \| manual_settings, mode, config, overrides, webhook_signing_secret | Gateway + `webhook_url` | `payments:write` | `payment.gateway.created` | LIVE_MODE_NOT_ALLOWED, CREDENTIALS_MODE_MISMATCH, CREDENTIALS_INVALID, INVALID (config schema), UNIQUE |
| `payment_gateway.update` | id, fields | Gateway | `payments:write` | `payment.gateway.updated` | as above |
| `payment_gateway.disable` / `.enable` | id, reason | Gateway | `payments:write` | `payment.gateway.updated` | — |
| `payment_gateway.delete` | id | `{deleted}` | `payments:write` | `payment.gateway.deleted` | DEPENDENCY (open authorizations/pending) |
| `payment_gateway.test_connection` | id | `{ ok, checks: [{name, ok, message}] }` (credentials, webhook reachability, mode) | `payments:write` | — | — |
| `payment_gateway.rotate_webhook_token` | id | Gateway + new `webhook_url` | `payments:write` | — | — |
| `payment_gateway.register_wallet_domain` | id, domain | `{ registered, instructions }` | `payments:write` | — | NOT_SUPPORTED |
| `channel_payment_method.list` | channel_id | methods (sorted) | `payments:read` | — | — |
| `channel_payment_method.get` | id | method with translations | `payments:read` | — | NOT_FOUND |
| `channel_payment_method.simulate` | channel_id, amount, billing_country?, shipping_country?, is_guest?, customer_group_ids?, delivery_kind?, locale? | available methods §8.1 (as `payment.methods_list`) | `payments:read` | — | — |
| `channel_payment_method.create` / `.update` | channel_id, gateway_id, method_type, display_name, description, instructions, icon, rules (§5.2) | method | `payments:write` | `channel_payment_method.updated` | INVALID (BR-F16-03), UNIQUE |
| `channel_payment_method.reorder` | channel_id, ordered ids | methods | `payments:write` | idem | — |
| `channel_payment_method.delete` | id | `{deleted}` | `payments:write` | idem | — |
| `channel_payment_method.translate` | id, locale, display_name, description, instructions | translation | `translations:write` | — | — |
| `channel_payment_settings.get` / `.update` | channel_id, fields (§5.4) | settings | `payments:read` / `payments:write` | `channel_payment_settings.updated` | INVALID, DEPENDENCY (fraud connection missing) |

Notes (F16.1):
- `channel_payment_method.simulate` runs §8.1 for a made-up shopper; it backs the live preview of §12.2 and lets agents check a configuration without a checkout. `channel_payment_method.translate` emits `channel_payment_method.updated` (`changes: ["translations"]`) and returns the method.
- Until F16.4, `payment_gateway.create` with `kind = connector` fails with INVALID (`connector_gateways_not_available`); `kind = app` arrives with F16.3 (`app_gateways_not_available` before).
- A manual gateway created without `mode` takes `live` in production and `test` elsewhere (§8.14).
- Reference templates (§5.1.3) are checked against the worst-case placeholder lengths `order_number` 12, `*_short` 8, `yyyy` 4, `random6` 6; the rendered reference must fit 35 characters.
- `fraud_check ≠ off` needs a usable F24 fraud connection (DEPENDENCY). Until the fraud hook (§8.13) is built no connection qualifies (stub port `FraudConnections`).
- `payment.methods_list` on a cancelled or expired order fails with ORDER_NOT_PAYABLE (409).

### 9.4 Admin operations — transactions, actions, disputes

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `payment_transaction.list` | filter: `order_id`, `checkout_id`, `customer_id`, `gateway_ids`, `method_types`, `state[]`, `currency`, `is_test`, `created_at`, `amount` range, `attention_required`, `authorization_expires_before`, `has_dispute`, `risk_level[]`; sort created_at/amount; search psp_reference/payment_reference/order number | page | `payments:read` | — | — |
| `payment_transaction.get` | id | Transaction with events | `payments:read` | — | NOT_FOUND |
| `payment_transaction.charge` | id, amount (default authorized) | Transaction | `payments:capture` | `payment.transaction.charge_requested` → `charged`/`failed` | ACTION_NOT_AVAILABLE, AMOUNT_EXCEEDS_AUTHORIZED, PARTIAL_CAPTURE_NOT_SUPPORTED |
| `payment_transaction.cancel` | id, amount? (partial void if supported) | Transaction | `payments:capture` | `payment.transaction.cancel_requested` → `canceled` | ACTION_NOT_AVAILABLE |
| `payment_transaction.refund` | id, amount, reason, `granted_refund_id?` (strongly recommended; refunds without a granted refund create one in F18 automatically with reason "Manual refund") | Transaction | `payments:refund` (+ `orders:refund` for F18 grant) | `payment.transaction.refund_requested` → `refunded`/`refund_failed` | AMOUNT_GREATER_THAN_AVAILABLE, REFUND_WINDOW_EXPIRED, ACTION_NOT_AVAILABLE |
| `payment.refund_for_granted_refund` | order_refund_id, transaction_id?, amount? | `{ executions: [{transaction_id, amount, status}] }` | `payments:refund` | as above | AMOUNT_GREATER_THAN_AVAILABLE |
| `payment_transaction.record_refund` | id, amount, reference, proof_asset_id?, granted_refund_id? (manual refund outside PSP) | Transaction | `payments:refund` | `payment.transaction.refunded` | — |
| `payment_transaction.retry_request` | id, event_id (unresolved request) | Transaction | same as original action | — | REQUEST_NOT_PENDING |
| `payment_transaction.request_status` | id | Transaction (+ poll result) | `payments:read` | — | NOT_SUPPORTED |
| `payment_transaction.resolve_manually` | id, event_id, result (success/failure), amount, reason (≥ 10 chars), reference | Transaction | `payments:write` | per result | STATE_TRANSITION |
| `payment_transaction.mark_as_paid` | transaction_id (manual transaction awaiting money) or order_id (its oldest one; without one a manual transaction is created for the outstanding amount, §17 Q4), amount (default outstanding; less leaves the rest pending as a new charge request with the same instructions, more overcharges, E17), reference (the one the payer quoted; stored as the event's `psp_reference`), proof_asset_id, paid_at (the event's `occurred_at`) | Transaction | `payments:mark_as_paid` | `payment.transaction.charged` | MARK_AS_PAID_DISABLED, PROOF_REQUIRED, ALREADY_PAID, ACTION_NOT_AVAILABLE {reason: `not_offline`} |
| `payment_transaction.create_manual` | order_id or checkout_id, gateway_id? (a manual gateway; default: the active manual gateway of `method_type`, else any active manual gateway), method_type (offline), name?, amount, event_type (`charge_success` default / `authorization_success`), reference?, reason, proof_asset_id?, paid_at? | Transaction | `payments:mark_as_paid` | `payment.transaction.created` + result | INVALID {reason: `no_manual_gateway`}, MARK_AS_PAID_DISABLED / PROOF_REQUIRED (charge_success) |
| `payment.charge_off_session` | order_id, customer_payment_method_id, amount, reason, idempotency key | Transaction | `payments:charge_off_session` | `payment.transaction.*` | METHOD_NOT_OFF_SESSION, MANDATE_MISSING, AUTHENTICATION_REQUIRED |
| `payment_transaction.metadata_update` | id, metadata/private_metadata | Transaction | `payments:write` | `payment.transaction.updated` | — |
| `payment_transaction.report` | period, group_by (day/gateway/method/currency/channel), filters | rows with sums | `payments:read` | — | — |
| `payment_transaction.anomalies` | type filter | list | `payments:read` | — | — |
| `customer_payment_method.list` | customer_id | methods | `payments:read` | — | — |
| `customer_payment_method.delete` | id | `{deleted}` | `payments:write` | `payment.method.deleted` | GATEWAY_ERROR |
| `payment_dispute.list` | filter status[], due_within_days, gateway, reason, order_id, assigned_user; sort evidence_due_at | page | `payments:read` | — | — |
| `payment_dispute.get` | id | Dispute (+ transaction, order summary, timeline) | `payments:read` | — | — |
| `payment_dispute.update` | id, evidence draft, notes, assigned_user_id | Dispute | `payments:disputes` | `payment.dispute.updated` | STATE_TRANSITION (evidence locked) |
| `payment_dispute.submit_evidence` | id | Dispute | `payments:disputes` | `payment.dispute.updated` | EVIDENCE_INCOMPLETE {missing[]}, NOT_SUPPORTED, DEADLINE_PASSED |
| `payment_dispute.accept` | id | Dispute | `payments:disputes` | `payment.dispute.closed` | NOT_SUPPORTED |
| `payment_dispute.link_transaction` | id, transaction_id | Dispute | `payments:disputes` | `payment.dispute.updated` | CURRENCY_MISMATCH, UNIQUE |
| `payment_webhook_receipt.list` / `.reprocess` / `.ignore` | filter status/gateway | receipts | `payments:write` (reprocess/ignore), `developer_logs:read` (list) | — | — |

Notes (F16.5, as built):
- Built: `payment_transaction.charge`, `.cancel`, `.refund`, `payment.refund_for_granted_refund`, `payment_transaction.retry_request` and `.resolve_manually`. All are `action` operations (`POST /payment-transaction/{id}/charge` …, `POST /payment/refund-for-granted-refund`), and all are MCP tools: `payment_refund_*` is in the orders toolset. They run through `PaymentActions` (app and connector gateways). The request event id is the idempotency key toward the provider (BR-F16-20), so none of these operations takes an idempotency key of its own. The gateway's request idempotency covers repeats.
- `retry_request` needs `payments:read` in the registry. The handler then checks the permission of the original action (`payments:capture` for charge/cancel, `payments:refund` for refund) and answers PERMISSION_DENIED without it. A request that already has a success or failure, or an event that is not a request, is REQUEST_NOT_PENDING. The retry sends the same request event again; no new request event is created.
- `resolve_manually` appends the success or failure event with `source = staff`. The event is linked to the request (`related_event_id`) and carries the reason as its message. A failure uses `failure_code = other`. The amount defaults to the request's amount.
- `refund_for_granted_refund` plans over the order's refundable transactions in the granted refund's currency, largest available first (ties: newest first), or only over `transaction_id`. It reports the execution to F18 through the `OrderRefunds` port (`get`, `executionUpdated` with succeeded/pending/failed sums). F18 is not built yet: `NoOrderRefunds` finds no granted refund (NOT_FOUND). `payment_transaction.refund` with `granted_refund_id` links the event but does not create the F18 grant itself ("Manual refund" waits for F18).
- Capture policies (§8.6) are the in-process `CapturePolicies` service: `onOrderCreated(orderId)` and `onFulfillment({orderId, value, shipping, first, orderFulfilled})`. F18 calls it until its events are consumed. Partial capture needs `partial_capture` on every gateway involved; otherwise the whole authorization is captured on the first fulfillment (`on_fulfillment`) or on the last one (`on_full_fulfillment`). Amounts are allocated over authorized transactions, oldest first.
- Requests without a result (§8.11, §8.17): the status poll job also flags app-gateway transactions whose oldest open request is ≥ 24 h old. It sets `attention_required`, adds an `info` event `request_unresolved`, emits `payment.transaction.attention_required`, and calls the staff notifier port (`PaymentStaffNotifier`, F25 inbox pending). `attention_required` clears on the next recompute without an anomaly.
- Authorization expiry warnings: the same job emits `payment.transaction.authorization_expiring` once per transaction when `authorization_expires_at` falls inside the channel's `authorization_expiry_warning_hours` (default 24). It also adds the `info` event `authorization_expiring`, which is how "once" is tracked. It does not set `attention_required`.
- Manual transactions (F16.6): `charge` records the reserved money as `charge_success` by staff and `cancel` settles an awaited offline payment with a `cancel_success` naming its charge request (§8.2); nothing is sent anywhere. `refund` stays a provider refund; money returned outside a provider is `record_refund` (any transaction kind, calls F18 `order.refund_execution_updated` when `granted_refund_id` is given).
- Not built yet: `request_status`, `charge_off_session` (F16.8), report/anomalies (F16.13), customer payment methods, disputes (F16.9) and the webhook receipt operations.

### 9.5 App-facing operations (app tokens; app must own the gateway/transaction)

| Operation | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `transaction.create` | checkout_id \| order_id, name, method_type, psp_reference, amounts as initial events (`events: [{type, amount, psp_reference, occurred_at, message}]`), method_details, available_actions, external_url, metadata | Transaction | `payments:write` (app) | For app-driven flows outside the session API (e.g. external terminals, marketplace payouts) |
| `transaction.update` | id, psp_reference, name, message, method_details, available_actions (restrict), external_url, metadata | Transaction | app owner | Cannot change amounts |
| `transaction.event_report` | `transaction_id` \| (`gateway_id` + `psp_reference`), `type`, `amount`, `psp_reference` (operation), `psp_event_id?`, `occurred_at`, `message`, `failure_code?`, `method_details?`, `stored_payment_method?`, `risk?`, `granted_refund_id?`, `dispute?` | `{ event, transaction, already_processed: bool }` | app owner | Idempotent (§5.6 uniqueness) |
| `transaction.events_list` | id | events | app owner | |

Notes (F16.2):
- `transaction.create` also takes the required `gateway_id` (the app gateway the transaction belongs to); the gateway must be `kind = app`, support `method_type` and the target currency. `transaction.event_report` names the transaction by `transaction_id` or by `gateway_id` + `transaction_psp_reference` (the transaction's own PSP reference), keeping `psp_reference` for the operation's reference.
- Ownership: when the caller is an app it must own the gateway (`gateway.app_id`), else PERMISSION_DENIED; other callers need `payments:write`. App tokens arrive with F04 apps; until then staff keys use these operations.
- `transaction.update` with `available_actions` stores the app's restriction in `payment_transaction.restricted_actions` (text[], null = no restriction); §8.4 intersects with it on every recompute. `available_actions: null` lifts the restriction.
- Amounts of reported events must fit the minor units of the currency (gateway exponent overrides apply) → AMOUNT_PRECISION_INVALID.
- Clamp anomalies (§8.2 step 4) add one `info` event `amount_mismatch` and `payment.transaction.attention_required` when they first appear; `attention_required` follows the latest recompute.

### 9.6 Gateway adapter request/response (connector interface & app sync payloads)

**`initialize_transaction` / `payment.transaction_initialize_session` request `data`:**

```json
{
  "action": { "type": "charge", "amount": "249.99", "currency": "PLN", "amount_minor": 24999 },
  "transaction": { "id": "txn_…", "merchant_reference": "txn_…", "idempotency_key": "txv_…" },
  "source": {
    "type": "checkout", "id": "chk_…", "channel": { "id": "chn_PL", "slug": "pl" }, "locale": "pl-PL",
    "email": "anna@example.com", "customer": { "id": "cus_…", "psp_customer_reference": "cus_ABC" },
    "billing_address": { "...": "Address VO" }, "shipping_address": { "...": "Address VO" },
    "lines": [ { "sku": "TEE-NV-M", "name": "Classic Tee", "quantity": 2, "unit_price_gross": "79.20", "total_gross": "158.40", "tax_rate": "23.0000" } ],
    "shipping": { "name": "DPD", "amount_gross": "14.99" },
    "totals": { "total_gross": "322.39", "tax_total": "…", "amount_due": "249.99" }
  },
  "payment_method": { "type": "blik", "customer_payment_method": null },
  "store_payment_method": "none",
  "off_session": false,
  "return_url": "https://shop.example.com/checkout/return?chk=chk_…",
  "customer_ip_address": "203.0.113.7",
  "user_agent": "…",
  "data": { "blikCode": "777123" }
}
```

**Response:**

```json
{
  "result": "CHARGE_REQUEST",
  "amount": "249.99",
  "psp_reference": "PAYU-8KX2…",
  "message": "Confirm the payment in your banking app",
  "action": { "type": "app_push", "expires_at": "2026-12-02T10:17:00Z" },
  "data": { "status": "WAITING_FOR_CONFIRMATION" },
  "external_url": "https://merch-prod.snd.payu.com/…",
  "payment_method_details": { "type": "blik" },
  "stored_payment_method": null,
  "risk": null
}
```
`result` ∈ {`AUTHORIZATION_SUCCESS`, `AUTHORIZATION_FAILURE`, `AUTHORIZATION_REQUEST`, `AUTHORIZATION_ACTION_REQUIRED`, `CHARGE_SUCCESS`, `CHARGE_FAILURE`, `CHARGE_REQUEST`, `CHARGE_ACTION_REQUIRED`}; `failure_code` from §5.6.2 on failures; `data` is passed to the storefront unchanged (≤ 32 KB, PAN guard).

**Charge / refund / cancel requested** (`payment.transaction_{charge|refund|cancel}_requested`): request `{ action: {type, amount, currency, amount_minor}, transaction: {id, psp_reference, idempotency_key}, granted_refund?: {id, reason, lines[]} }` → response `{ result: CHARGE_SUCCESS|CHARGE_FAILURE|REFUND_SUCCESS|REFUND_FAILURE|CANCEL_SUCCESS|CANCEL_FAILURE|null (deferred), amount, psp_reference (operation), message }`; `null`/empty = deferred, app must later call `transaction.event_report`.

**Stored methods** (`payment.list_stored_methods`): `{ customer: {id, email, psp_customer_reference}, channel }` → `{ methods: [{ psp_method_token, method_type, display {...}, fingerprint, usage, is_default }] }`.

### 9.7 Internal service contracts (in-process; used by F15, F18, F11)

| Contract | Caller | Input | Output / effect |
|---|---|---|---|
| `payment.available_methods(target)` | F15 (`checkout.payment_methods`), F18 (pay-later links) | checkout or order | §8.1 list |
| `payment.checkout_summary(checkout_id)` | F15 | | `{ authorized, charged, refunded, pending: {authorize, charge, refund, cancel}, authorize_status, charge_status, transactions[] (id, method, state, amounts), offline_pending_amount, has_offline_transaction_covering(amount) → bool }` — computed against `checkout.amount_due_amount` |
| `payment.order_summary(order_id)` | F18 | | same shape against the order's entitled amount (§8.5) |
| `payment.compute_statuses(entitled, transactions)` | F15, F18 (draft/edit previews) | | §8.5 pure function |
| `payment.transactions_reassign_to_order(checkout_id, order_id)` | F15 completion (inside its DB transaction) | | Sets `order_id` on all checkout transactions; re-renders offline `payment_reference` with the order number; recomputes order statuses (returned to F18 in the same transaction) |
| `payment.release_checkout_funds(checkout_id)` | F15 expiry | | §8.9 (immediate if TTL elapsed) |
| `payment.refund_for_granted_refund(order_refund_id, transaction_id?, amount?)` | F18 | | §8.8 |
| `payment.void_remaining(order_id, reason)` | F18 (cancel, final capture) | | Cancels remaining authorizations |
| `payment.capture_for_fulfillment(fulfillment_id)` | F18 | | §8.6 |
| `payment.charge_off_session(order_id, customer_payment_method_id, amount, reason, idempotency_key)` | F11, F18 | | §8.10 → `{ transaction, status: charged\|failed\|pending, failure_code?, on_session_retry? }` |
| `payment.mark_as_paid(order_id, amount, reference, proof_asset_id?, actor)` | F18 (`order.mark_as_paid`) | | §6.4 BR-F16-31 (`OfflinePayments.markOrderPaid`) |
| `payment.cancel_offline_for_order(order_id)` | F18 (`order.cancelled` / `order.expired`) | | BR-F16-32: `cancel_success` for every awaited offline amount of the order, no PSP call (`OfflinePayments.cancelForOrder`, F16.6) |

### 9.8 MCP specifics

- Tools mirror Admin ops. `readOnlyHint`: list/get/report/anomalies/dispute list/get. `destructiveHint`: `payment_transaction_refund`, `payment_transaction_cancel`, `payment_transaction_charge`, `payment_charge_off_session`, `payment_transaction_mark_as_paid`, `payment_transaction_resolve_manually`, `payment_gateway_delete`, `payment_dispute_accept`.
- Money-moving MCP tools require `confirm: true` and return a preview (amount, transaction, order, resulting statuses) when called without it.
- MCP sessions never receive `psp_method_token_enc`, webhook payloads, or `data` passthrough contents.
- Composite tool `payments_attention_summary`: authorizations expiring soon, stuck pending requests, disputes due soon, overcharged orders, paid-not-completed checkouts (F15).

---

## 10. Events

### 10.1 Emitted

Payload = Transaction (admin shape without events list, plus the triggering event) unless noted.

| Event | Trigger | Notes | Consumers |
|---|---|---|---|
| `payment.transaction.created` | transaction inserted | `checkout_id`, `order_id`, method, amount requested | W |
| `payment.transaction.updated` | amounts/state changed | `changes` of amount fields & state | W |
| `payment.transaction.action_required` | *_action_required | `action.type` (no URLs with secrets) | W A |
| `payment.transaction.authorized` | authorization_success | | W A |
| `payment.transaction.charged` | charge_success | includes `source` (psp/staff mark-as-paid) | W A |
| `payment.transaction.failed` | authorization_failure / charge_failure | `failure_code`, `failure_detail`, attempt number | W A (failed-payment journeys) |
| `payment.transaction.refunded` | refund_success | `granted_refund_id`, amount | W A |
| `payment.transaction.refund_failed` | refund_failure | `granted_refund_id` | W |
| `payment.transaction.canceled` | cancel_success | | W A |
| `payment.transaction.chargeback` | charge_back / reversal | `dispute_id`, amount, reversal flag | W |
| `payment.transaction.charge_requested` / `refund_requested` / `cancel_requested` | request events (staff/system) | async notification (sync handling uses extension points) | W |
| `payment.transaction.authorization_expiring` | warning window reached | `expires_at`, outstanding amount | W (staff alert) |
| `payment.transaction.risk_assessed` | risk result | score, level, decision, recommendation | W (F18 hold) |
| `payment.transaction.attention_required` | stuck/anomaly | reason | W (staff alert) |
| `payment.dispute.opened` / `updated` / `closed` | dispute changes | Dispute | W |
| `payment.dispute.evidence_due_soon` | alert schedule | `days_left` | W (staff) |
| `payment.method.saved` / `payment.method.deleted` | customer_payment_method changes | display only (no token) | W A |
| `payment.gateway.created` / `updated` / `deleted` / `health_changed` | config/health | secrets masked | W |
| `payment.webhook.verification_failed` | invalid signature (rate-limited 1/min/gateway) | gateway id, IP | W (security) |
| `channel_payment_settings.updated`, `channel_payment_method.updated` | config | | W |

02 §4 core names `payment.transaction.authorized/charged/failed/refunded/canceled` are covered.

### 10.2 Consumed

| Event | Source | Handling |
|---|---|---|
| `order.created` | F18 | capture trigger on_order_created; offline reference re-render with order number (via reassign op) |
| `order.fulfillment.created` / `order.fulfillment.shipped` / `order.fulfilled` | F18 | capture triggers (§8.6) |
| `order.cancelled` / `order.expired` | F18 | void / offline cancel / refund policy (§8.6, BR-F16-32) |
| `order.updated` (totals changed by edit) | F18 | recompute statuses |
| `checkout.expired`, `checkout.completion_failed` | F15 | funds release scheduling (§8.9) |
| `customer.merged` | F14 | re-point `customer_payment_method`, transactions' `customer_id` |
| `customer.erased` | F14 | delete saved methods (PSP detach), redact `method_details.holder_name`, `customer_ip_address`, PayPal payer email hash kept |
| `app.deleted` / `app.deactivated` | F04 | gateways of the app → status error; open authorizations flagged attention |
| `integration_connection.updated/disconnected` | F24 | health recheck |

---

## 11. Permissions

| Code | Grants |
|---|---|
| `payments:read` | View gateways (masked), methods, settings, transactions, events, disputes, reports, saved methods (display) |
| `payments:write` | Configure gateways, channel methods & settings, test connections, resolve stuck requests manually, metadata, delete saved methods, webhook receipt reprocess |
| `payments:capture` | Capture (charge) and void (cancel) authorizations |
| `payments:refund` | Execute refunds against transactions, record manual refunds |
| `payments:mark_as_paid` | Mark orders as paid, create manual transactions |
| `payments:charge_off_session` | Charge saved payment methods (MIT) |
| `payments:disputes` | Manage disputes (evidence, accept, assign) |

Defaults: Store admin all; Order manager `payments:read`, `payments:capture`, `payments:refund`, `payments:mark_as_paid`; Customer support `payments:read`; Developer (store) `payments:read`, `payments:write` in non-production only (role scope); Read-only `payments:read`. Apps implementing gateways need `payments:write` (scoped to own gateways/transactions) — granted via app manifest.

---

## 12. Dashboard UI

Navigation (F25): **Settings → Payments** (gateways), **Settings → Channels → [channel] → Payments**, **Orders → Disputes**, **Orders → Transactions** (report & attention). Widgets embedded in F18 Order detail and F15 Checkout detail. App mounts: `payment_transaction.detail.more_actions`, `order.payments.widgets`.

### 12.1 Payment gateways (`/settings/payments`)

Table columns: Name, Provider (logo + key), Kind (Connector / App / Manual), Mode (TEST yellow / LIVE green badge), Status & health (dot + last check), Methods (chips), Channels (count; tooltip list), Created. Filters: kind, mode, status. Row actions: Edit, Test connection, Disable/Enable, Delete (blocked with explanation when open authorizations).

**Add gateway wizard** (drawer, 4 steps):
1. *Choose provider*: grid of (a) built-in connectors from F24 catalog (category payment), (b) installed apps exposing payment gateways, (c) Manual methods (Bank transfer, Cash on delivery, Cash on pickup, Invoice / net terms, Other). Disabled cards show requirements ("Install the Adyen app first").
2. *Credentials*: connector → select or create F24 connection (fields from connector schema: API keys as secret inputs with "•••• last4" after save; environment test/live selector; in non-production the Live option is disabled with tooltip "Live mode is only available in production environments"); app → choose app gateway id; manual → instructions editor (Markdown with placeholder chips `{{payment_reference}}`, `{{due_days}}`, `{{amount}}`), bank account (holder, IBAN with live mod-97 validation "IBAN checksum is invalid", BIC, bank name), reference template with live preview ("ORDER-1042"), due days, allows unpaid completion (locked on), auto-cancel unpaid.
3. *Settings*: Name, flow override (Use channel default / Authorize / Charge), capture trigger override, authorization validity hours (prefilled), connector config fields (statement descriptor ≤ 22 chars "Use letters, numbers and spaces only", 3DS mode), webhook signing secret (secret input) and the **webhook URL** with copy button and "Register automatically" (if connector supports).
4. *Review & test*: runs `test_connection` showing check list (credentials ✓, mode ✓, webhook reachable ✓/⚠). Save.

Empty state: "No payment providers yet. Connect a provider to accept payments, or add a manual method like bank transfer." + buttons.

### 12.2 Channel payments (`/settings/channels/:id/payments`)

**Settings card** (form; save bar): Default flow (radio: Charge immediately / Authorize only), Capture trigger (select: Manually / When order is created / On each fulfillment / When fully fulfilled) + delay minutes + partial capture toggle + shipping captured with (first/last fulfillment), Authorization expiry warning (hours) + auto-capture before expiry, Release funds for unfinished checkouts (toggle + hours + cut-off date), On order cancel (Void authorizations toggle; Refund charged: Manual/Automatic), Auto-refund overcharges (toggle), Allow mark as paid (toggle) + require proof, Max payment attempts per checkout, Fraud check (Off / Before authorization / After authorization + connection select + hold/block thresholds sliders 0–100; "Block threshold must be higher than hold threshold"), Dispute alerts (multi-number chips: 7, 3, 1), Allow test gateways in production (production only; red warning "Orders paid with test gateways are not real payments").

**Methods list** (drag handle to sort): icon, display name, method type, gateway (+ mode badge), rules summary ("PL, DE · 10–5 000 PLN · Guests allowed · Wholesale only"), express ✓, save methods mode, enabled toggle, default radio. "+ Add method" → drawer:

| Field | Editor | Validation |
|---|---|---|
| Gateway & method | cascading selects (only types supported by gateway & channel currency) | "This gateway doesn't support PLN" |
| Display name [T] | text + translations button | required, ≤ 100 |
| Description [T] | textarea | ≤ 500 |
| Instructions [T] (offline) | rich text with placeholders | |
| Icon | asset picker (F09) | image ≤ 1 MB |
| Countries / excluded countries | country multi-select limited to channel countries | |
| Min / max amount | money inputs | "Maximum must be greater than minimum" |
| Customer groups / excluded groups | group multi-select (F14) | |
| Allow guests | toggle | |
| Delivery kinds | checkboxes (Shipping, Click & collect, Pickup point) | |
| Requires billing address | toggle | |
| Flow override | select | |
| Express checkout | toggle (only wallet types; shows "Register Apple Pay domain" action) | |
| Save payment methods | segmented Off/Optional/Always for signed-in | requires gateway tokenization |
| Max attempts per checkout | number 1–20 | |

Live preview panel: "Shopper in PL paying 250 PLN as guest sees: BLIK, Card, PayPal, Bank transfer" (calls `payment.methods_list` simulation with chosen country/amount/group/guest inputs).

### 12.3 Order payments widget (inside F18 order detail)

Header: Payment status pills (Charge: Partial/Full/Overcharged; Authorize: …), amounts summary table: Order total · Gift cards · Store credit · **To be paid via payments** · Authorized · Captured · Refunded · Pending · Outstanding (red when > 0) / Surplus (orange when overcharged with "Refund surplus" button).

Per transaction card: method icon/name (Visa •••• 4242, BLIK, Bank transfer ref ORDER-1042 due 9 Dec), gateway + mode, state pill, amounts grid (authorized/charged/refunded/canceled/pending), risk badge (Normal/Elevated/High with score tooltip), PSP reference with copy + "Open in PSP" link, attention banner ("Refund request pending for 26 h — [Retry] [Request status] [Resolve manually]"), expandable **timeline** (events: icon per family, type label, amount, source (Shopper / PSP webhook / App / Staff name / System), time, message/failure code, link to granted refund or dispute).

Actions (buttons shown per `available_actions` & permissions):
- **Capture** dialog: amount (money input, default = min(authorized, outstanding)), helper "Up to 300,00 zł authorized; 180,00 zł outstanding on the order", partial capture note when unsupported ("This provider captures once; the remainder will be released"), confirm button "Capture 180,00 zł". Validation: "Amount exceeds the authorized amount (300,00 zł)", "Amount must be greater than 0", "Too many decimal places for PLN".
- **Void** dialog: "Release the remaining authorization of 120,00 zł? This cannot be undone." (partial void field when supported).
- **Refund** dialog: launched from F18 "Refund" flow (granted refund) or directly: choose transaction(s) (preselected), amount per transaction (≤ refundable), reason (select + text), "Create refund record in order" (F18 granted refund, checked & locked when no granted refund given), notify customer (F19), summary ("Refunding 50,00 zł to Visa •••• 4242"). Validation: "Amount exceeds refundable amount (250,00 zł)", "Refund window for this provider expired (180 days) — record a manual refund instead".
- **Mark as paid** dialog (offline/unpaid orders): amount (default outstanding), payment date, reference (prefilled with payment reference), proof upload (required if configured: "Attach a proof of payment"), note.
- **Record manual payment / refund** dialogs (cash, external terminal).
- **Charge saved card** (permission): method select (customer's off-session methods), amount, reason (select: adjustment, additional item, other + text), warning "The customer will be charged without being present", confirm with typed amount.
- **Retry / Request status / Resolve manually** for stuck requests (resolve requires reason ≥ 10 chars and shows audit notice).

### 12.4 Checkout payments widget (F15 checkout detail)

Same card component, read-mostly. Banner when payments exist but checkout not completed ("Authorized 249,99 zł — checkout not completed for 3 h. Funds will be released at 16:20 [Release now] [Complete checkout]").

### 12.5 Disputes (`/orders/disputes`)

Columns: Dispute (PSP ref), Order (#, link), Customer, Amount, Reason, Kind (Inquiry/Chargeback), Status pill, Evidence due (countdown; red ≤ 3 days, grey when submitted), Gateway, Assigned to, Opened. Filters: status, due within (presets 3/7/14 days), gateway, reason, assigned to me, kind. Sort: evidence due asc (default), opened desc, amount. Bulk: assign.

**Dispute detail** (page): header with status & countdown, amount, reason (+ network code), transaction & order links, timeline (dispute updates + chargeback events); **Evidence form** (sections per reason; fields from §5.8.1 with prefilled values marked "From order"/"From tracking"; file uploads to F09 with kind select; character counters; "Save draft"); actions **Submit evidence** (confirm: "Evidence can only be submitted once"), **Accept dispute** (confirm with consequences), assign user, internal notes. Validation: "Add shipping documentation for 'Product not received' disputes". Empty state: "No disputes. 🎉 Chargebacks and inquiries from your payment providers appear here."

### 12.6 Transactions report & attention (`/orders/transactions`)

Tabs: **Report** (filters period/channel/gateway/method/currency/test; chart of captured vs refunded per day (F22 chart component); table grouped by chosen dimension with sums: authorized, captured, refunded, chargebacks, fees, net; Export (F23)); **All transactions** (list with filters §9.4, row → order/checkout); **Attention** (anomalies by type with counts and per-row actions; webhook receipts deferred/failed with Reprocess/Ignore).

---

## 13. Edge cases & failure modes

| # | Case | Handling |
|---|---|---|
| E1 | Double click on "Pay" | Same idempotency key → same transaction; different keys within 10 s for same amount/method → second rejected `DUPLICATE_PAYMENT_ATTEMPT` unless first failed |
| E2 | Webhook arrives before initialize response stored | Receipt deferred, processed after transaction row exists (retry 1 min) |
| E3 | Initialize times out but PSP charged | Request pending → webhook/poll appends charge_success; checkout auto-completes (F15) |
| E4 | Shopper pays twice (two tabs, two methods) | Both charged → checkout `overcharged` → order created; `auto_refund_overcharge` refunds newest surplus, else staff alert |
| E5 | Cart total reduced after authorization | `authorize_status` stays full; on completion entitled < authorized; capture only entitled; remainder voided at capture/after order |
| E6 | Cart total increased after authorization | `CHECKOUT_NOT_FULLY_PAID`; storefront initializes a second transaction for the difference (or incremental authorization if supported) |
| E7 | Partial capture on gateway without multiple captures | Remainder released by PSP; synthesized cancel accounting via PSP event; later fulfillments require new payment (staff charge saved method or payment link via F18) |
| E8 | Authorization expires before fulfillment | Warning event; auto-capture-before-expiry option; after expiry `authorization_expired` → order authorize_status drops → F18 shows "payment required" |
| E9 | Refund fails (card closed) | `refund_failure`; F18 granted refund failed → staff offers store credit / bank transfer (manual refund record) |
| E10 | Refund succeeded then reversed by bank | `refund_reverse` → charged increases → order may become overcharged again → alert |
| E11 | Chargeback on partially refunded order | charge_back amount may exceed remaining charged → clamp & anomaly flag; dispute shows details |
| E12 | PSP sends event in different currency | Anomaly; not applied; attention |
| E13 | App gateway uninstalled with open authorizations | Gateway status error; staff can resolve manually or reinstall app; deletion blocked |
| E14 | Live credentials pasted in staging | Rejected `CREDENTIALS_MODE_MISMATCH` |
| E15 | Environment cloned to staging | Gateways cloned disabled in test mode without credentials (§8.14) |
| E16 | Bank transfer paid with wrong reference | Staff search by amount/customer; mark as paid on correct order; reference recorded |
| E17 | Bank transfer overpaid | mark_as_paid amount > outstanding → `overcharged`; staff refunds via manual refund record |
| E18 | COD order refused at door | F18 cancels/returns; offline pending canceled (no money moved) |
| E19 | Off-session charge requires SCA | `AUTHENTICATION_REQUIRED`; F11 upsell offers on-session confirmation |
| E20 | Saved card expired | status expired; hidden from lists; PSP network token updates (account updater) via webhook → re-activated with new expiry |
| E21 | Dispute webhook for unknown transaction (pre-migration order) | Receipt deferred then ignored with alert; staff can link manually (`payment_dispute.link_transaction`, permission `payments:disputes`) |
| E22 | PAN accidentally sent in `data` by a buggy storefront | `PAN_NOT_ALLOWED`; payload dropped from logs; security metric |
| E23 | Clock skew in PSP timestamps | Adjustment ordering uses `occurred_at`, ties by `created_at`; amounts otherwise order-independent |
| E24 | Same psp_reference reused by PSP across different transactions | Unique per gateway prevents; second event becomes anomaly with attention |
| E25 | Zero-amount authorization for card verification (tokenization only) | `requested_amount = 0` allowed only in tokenization sessions; never counted |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| PCI DSS | SAQ-A scope: no PAN/CVV/track data stored, processed or transmitted by platform servers; card entry exclusively via PSP hosted fields/iframes/redirects; PAN guard on all inputs; TLS 1.2+; access to payment config audited |
| Secrets | Credentials in F24 `secret_ref` (KMS); webhook secrets write-only; saved-method tokens envelope-encrypted; decryption only inside adapter calls; key rotation yearly |
| Latency | `payment.methods_list` p95 < 150 ms (excl. app chain); initialize overhead (platform) p95 < 150 ms excl. PSP; webhook ACK < 2 s p99; status recompute < 50 ms |
| Throughput | 100 initializes/s and 500 webhook events/s per region per env cluster |
| Reliability | Inbox-based webhook processing (at-least-once, idempotent); polling for missing results; no money operation without persisted request event first |
| Idempotency | Outgoing: request event id as PSP idempotency key; incoming: unique psp_event_id / report dedupe; API: Idempotency-Key required for money actions |
| Consistency | Amounts derived only from events; recompute in same DB transaction as event insert; status propagation to F15/F18 within same transaction (F18/F15 contracts are in-process) |
| Retention | Transactions & events 10 years (financial); webhook receipts 90 days (payload 30 days); `customer_ip_address` 180 days; F24 integration logs per F24 |
| Observability | Metrics: authorization/charge success rate by gateway/method, decline codes, 3DS challenge rate, webhook lag, deferred receipts, pending > 1 h, refunds pending, disputes open, anomalies; alerts on gateway health failing, success rate drop > 20 % vs 7-day baseline |
| Audit | All config changes and staff money actions in F02 audit log with before/after and reason |
| Test mode | Enforced per §8.14; test transactions visually flagged everywhere |

---

## 15. Acceptance criteria

- **AC-F16-01** Given a staging environment, When creating a Monri gateway with `mode = live`, Then `LIVE_MODE_NOT_ALLOWED`; with test mode and production credentials (the connector's credential check against Monri's test environment is rejected), Then `CREDENTIALS_MODE_MISMATCH`. (Stripe, after MVP: an `sk_live_` key in test mode gives the same error.)
- **AC-F16-02** Given channel PL with BLIK (min 1, max 50 000 PLN, countries PL) and invoice (group Wholesale only, guests not allowed), When a guest in PL with 250 PLN lists methods, Then BLIK is listed and invoice is not.
- **AC-F16-03** Given an authorization flow transaction of 300.00 and events per §8.2 worked example, Then after each event the amounts equal the table rows.
- **AC-F16-04** Given events arriving in reverse order (refund_success before charge_success), When all have arrived, Then amounts equal the in-order result.
- **AC-F16-05** Given an order with total 300.00, gift card 50.00, and transactions charged 250.00, Then `charge_status = full`; after a granted refund of 50.00 to payments executed (charged 200.00), Then `charge_status = full`; before execution (charged 250.00, entitled 200.00), Then `overcharged`.
- **AC-F16-06** Given entitled 0.00 and no transactions, Then `charge_status = full` and `authorize_status = full`.
- **AC-F16-07** Given a BLIK initialize returning `CHARGE_REQUEST`, When the PSP webhook `charge_success` arrives, Then the transaction becomes `charged`, the checkout `charge_status = full`, and F15 auto-completion is triggered.
- **AC-F16-08** Given the same webhook delivered 3 times, Then exactly one `charge_success` event exists and 2 receipts are dropped as duplicates.
- **AC-F16-09** Given an invalid webhook signature, Then 401 is returned, no receipt/event is created and `payment.webhook.verification_failed` is emitted (rate-limited).
- **AC-F16-10** Given an authorized 300.00 transaction with capture trigger on_fulfillment and partial capture, When a fulfillment worth 120.00 (+ shipping 15.00 on first) is created, Then a charge_request of 135.00 is sent and on success authorized = 165.00, charged = 135.00.
- **AC-F16-11** Given a capture request of 350.00 on 300.00 authorized (no over-capture), Then `AMOUNT_EXCEEDS_AUTHORIZED`.
- **AC-F16-12** Given an F18 granted refund of 80.00 and two transactions charged 50.00 and 100.00, Then refund execution plans 80.00 on the 100.00 transaction (largest-first) and, on success, F18 is notified with status success.
- **AC-F16-13** Given a refund request without result after 24 h, Then the transaction has `attention_required = true`, a staff notification exists, and `retry_request` re-sends with the same idempotency key.
- **AC-F16-14** Given bank transfer selected at checkout, Then the transaction has `charge_action_required` with instructions, reference `ORDER-<number>` after completion, `payment_due_at = completion + 7 days`, the checkout completes unpaid, and `charge_status = none`; When staff marks it paid with a reference, Then `charge_success` (source staff) and order `charge_status = full`.
- **AC-F16-15** Given a checkout with an authorized transaction inactive for longer than `checkout_ttl_before_releasing_funds_hours` and no order, Then a cancel request is issued and on success `canceled_amount = authorized`.
- **AC-F16-16** Given `store_payment_method = off_session` on a successful card payment of a registered customer, Then a `customer_payment_method` (usage off_session, mandate timestamp) exists and `payment.method.saved` is emitted; a guest cannot request it (`INVALID`).
- **AC-F16-17** Given an off-session charge that the PSP answers with authentication required, Then the transaction has `charge_failure` with `authentication_required` and the API returns `AUTHENTICATION_REQUIRED`.
- **AC-F16-18** Given a dispute webhook with evidence due in 7 days, Then a `payment_dispute` in `needs_response` exists; on days 7, 3 and 1 one alert each is emitted; when funds withdrawn, a single `charge_back` event reduces charged.
- **AC-F16-19** Given `data` containing "4242 4242 4242 4242", Then `transaction_initialize` fails with `PAN_NOT_ALLOWED` and the value appears in no log.
- **AC-F16-20** Given PLN amount 12.345, Then `AMOUNT_PRECISION_INVALID`; JPY 1200 converts to 1200 minor units; KWD 1.234 to 1234.
- **AC-F16-21** Given fraud_check after_authorization with hold threshold 60 and a score of 75, Then `payment.transaction.risk_assessed {recommendation: hold}` is emitted.
- **AC-F16-22** Given an app gateway whose `payment.transaction_refund_requested` returns empty (deferred), When the app later calls `transaction.event_report(refund_success)` twice, Then one refund_success exists and the second call returns `already_processed: true`.
- **AC-F16-23** Given a gateway with open authorizations, When deleted, Then `DEPENDENCY`.
- **AC-F16-24** Given an MCP refund tool call without `confirm: true`, Then a preview is returned and no request event is created.
- **AC-F16-25** Given a Monri gateway in test mode for channel `BA – BAM`, When a shopper pays 97.50 BAM by card with a 3-D Secure challenge through Monri Components and Monri sends the success callback, Then the transaction is `charged` (or `authorized` with capture policy `on_fulfillment`), the checkout `charge_status = full`, and a duplicate callback creates no second event.
- **AC-F16-26** Given an authorized Monri transaction of 120.00 EUR, When staff capture 80.00 and then void the rest, Then the ledger shows `charge_success` 80.00 and `cancel_success` 40.00 if Monri supports partial capture for the merchant (capability flags), else capture is offered only for the full amount (§8.4).

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F16.1** Config core | `payment_gateway_config` (manual kind), `channel_payment_method` (+ translation), `channel_payment_settings`, test-mode rules, `payment.methods_list` (§8.1 without app chain), admin CRUD + MCP | F05, F14 (groups), F02 | AC-F16-02 (manual methods) |
| **F16.2** Transaction ledger | `payment_transaction`, `payment_transaction_event`, recompute (§8.2–8.4), `compute_statuses` (§8.5), F15/F18 notification contracts, app-facing ops (`transaction.create/update/event_report`), events | F16.1, F15.2 (stub ok), F18 (stub ok) | AC-F16-03, 04, 05, 06, 22 |
| **F16.3** Session flow (app gateways) | `gateway_initialize`, `transaction_initialize`, `transaction_process` via F04 extension points, charge/refund/cancel requested, PAN guard, idempotency, attempts limits | F16.2, F04 sync extensions | AC-F16-19, 20 |
| **F16.4** Connector framework + Monri | `PaymentConnector` interface in F24, **Monri** connector (WebPay Components card fields with 3DS, Redirect fallback, instalments, authorize/capture/void/refund, tokenization hook for F16.8), callback endpoint + inbox (`payment_webhook_receipt`), callback verification, status polling (F24 §9.9.1). Monri is the only PSP at MVP (decision 2026-12-03, 90 §C14) | F16.3, F24 framework | AC-F16-08, 09, 25, 26 |
| **F16.5** Staff actions & capture policies | capture/void/refund ops, granted-refund execution (F18), capture triggers & partial capture, authorization expiry warnings, retry/resolve manually | F16.2, F18 refunds & fulfillment events | AC-F16-10, 11, 12, 13 |
| **F16.6** Offline methods | bank transfer / COD / invoice flows, reference rendering, mark as paid, manual transactions/refunds, cancel on expiry | F16.2, F18 unpaid order handling | AC-F16-14 |
| **F16.7** Funds release | release job for unfinished checkouts, F15 expiry hook | F16.5, F15.10 | AC-F16-15 |
| **F16.8** Saved methods & off-session | `customer_payment_method`, tokenization sessions, storage from payments, list/delete (incl. app sync), off-session charge contract for F11 | F16.3/4, F14 | AC-F16-16, 17 |
| **F16.9** Disputes | `payment_dispute`, webhook mapping, alerts, evidence & accept via connector, dashboard list/detail | F16.4, F25 notifications, F09 | AC-F16-18 |
| **F16.10** Risk & fraud | PSP risk passthrough, F24 fraud connector hook, thresholds, events | F16.4, F24 | AC-F16-21 |
| **F16.11** Dashboard | gateways wizard, channel payments, order/checkout payments widgets & dialogs, transactions report & attention | F16.5–F16.9, F25, F18 UI host | UI §12 |
| **F16.12** Additional connectors (after MVP, M5 T5-D) | **Stripe** (cards, wallets, Link, SEPA, BLIK, P24; first after MVP), PayU (incl. BLIK), Przelewy24 (incl. verify), PayPal (orders API, shipping callbacks for F15 express), Adyen, Klarna, Mollie — one slice per connector | F16.4 | Connector conformance suite passes (shared test kit: initialize/process/capture/refund/cancel/webhook replay/out-of-order) |
| **F16.13** Reconciliation v1 & MCP composite | `payment_transaction.report`, anomalies job, `payments_attention_summary`, export via F23 | F16.5 | AC-F16-24 |

Parallelization: F16.3 and F16.6 in parallel after F16.2; F16.5/8/9/10 in parallel after F16.4; each connector in F16.12 is independent.

---

## 17. Open questions

1. **NEW tables**: `payment_webhook_receipt`, `channel_payment_method_translation`; NEW API prefix `cpy` for `channel_payment_method` (registry lists no prefix; `cpm` is taken by `customer_payment_method`).
2. **Payout reconciliation** (settlement reports vs transactions, fees, FX) — deferred to v2; confirm v1 scope (report + anomalies) is acceptable.
3. **F18 fields relied on**: `sales_order.total_gross_amount`, `gift_card_applied_amount`, `store_credit_applied_amount`, `total_granted_refund_to_payments_amount` (or equivalent: Σ `order_refund.amount` where destination = original payment), `payment_due_at`, `charge_status`, `authorize_status`, `is_test`; internal ops `order.on_payment_status_changed`, `order.refund_execution_updated`; `order_refund.destination` enum including `original_payment`, `store_credit`, `gift_card`, `manual`.
4. **Overlap with F18 "mark-as-paid strategy"** (Saleor `markAsPaidStrategy`): in this platform marking paid always creates a manual transaction; F18 `channel_order_settings` should not duplicate the strategy flag.
5. **Payment surcharges** (COD fee, PayPal fee pass-through) — v2; requires a pricing pipeline step in F15 (tender-specific fee line) and tax treatment.
6. **F24 connector definition** must include `capabilities.payment` (§5.1.2), credential mode validation hook, `currency_exponent_overrides`, and the `PaymentConnector` method set (§2.3).
7. **Incremental authorization** (hotel-style top-ups when cart increases) — capability modeled, flow not specified for v1 (storefront creates an additional transaction instead).
8. **Order hold on risk** is an F18 feature (`order.hold`); F16 only emits recommendations — confirm F18 implements holds.
9. Should refunds to store credit (F13) be modeled as F16 transactions (method `store_credit`) for a unified money view? Current proposal: no — F13 ledger is authoritative; F18 aggregates both.
10. Bank-feed integrations (automatic matching of incoming transfers by reference via F24 accounting/bank connectors) — v2; v1 manual mark as paid.
