# F18 — Orders, Fulfillment, Returns & Refunds

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-01, C-05, R-05, R-13**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 4 (Transactions) · **Owner tables:** see §5 · **Normative inputs:** `01-conventions.md` (§3 human numbers, §6 money/rounding/pipeline & AppliedDiscount, §7 inventory contract, §8 timelines, §9 events, §11 API), `02-entity-registry.md` (F18 tables & prefixes `ord`, `orl`, `ful`, `ret`, `rfd`, `oin`; fixed FKs `sales_order.checkout_id/customer_id/channel_id`, `order_line.variant_id` nullable, `order_refund.transaction_id`, `order_fulfillment.warehouse_id`; core events `order.*`), `F05` (number formats, URL templates `{order_token}`, `ChannelSettingsProvider`), `F10` (allocation/deduction/restock contract), `F13` (AppliedDiscount, engine, tenders, gift cards, store credit), `F17` (delivery options, labels, tracking hooks).
>
> **Clarification of 01 §7 binding for F10:** stock is deducted when a fulfillment enters status `fulfilled` (a fulfillment created without approval/WMS step is created directly as `fulfilled`, i.e. deduction at creation).

---

## 1. Summary

### 1.1 Purpose
F18 owns the **order as the immutable commercial record** and everything that happens after purchase: confirmation, payment status aggregation, editing, cancellation, fulfillment (physical, digital, gift card, pickup), shipping hand-off, delivery, returns (RMA) with inspection and restock, exchanges, refunds (to payment, store credit, gift card or offline), invoices and credit notes, timeline, notes, risk holds, unpaid-order handling, staff draft orders and the shopper's order/returns API.

### 1.2 In scope
- `sales_order` with full snapshots (customer, addresses, channel tax mode, delivery, prices, discounts, taxes), human numbers, public token, origin, tags, metadata, risk, hold, test flag.
- `order_line` snapshots (names incl. translated, SKU/GTIN, attributes, category/brand, prices undiscounted/discounted net/gross, order-discount allocation, tax rate/class/country, cost, quantities ordered/fulfilled/returned/refunded/cancelled, gift/bundle/preorder flags).
- Order status machine + orthogonal charge, authorize, refund and shipment statuses.
- Creation from checkout (snapshot contract with F15), API/import creation, reissue/exchange creation.
- Draft orders: staff-created, custom prices with reason, manual discounts, vouchers, shipping, tax calculation, payment link / invoice sending, completion, expiry.
- Manual/automatic confirmation, risk assessment & holds.
- Order editing after placement with staged edit sessions, re-pricing rules, edit window and balance settlement (additional payment or refund).
- Cancellation (full and partial) with stock release, discount/tender release, void/refund.
- Fulfillment: per warehouse, partial, approval step, WMS pending step, packing slips, picking lists, tracking & labels (F17), digital auto-fulfillment (F07 links), gift card issuance (F13), bundles, click & collect ready/collected flow, cancel with restock.
- Returns/RMA: storefront self-service within channel return window, staff-created returns, reasons, approval, return labels (F17), receiving & inspection per line, restock decision per line, resolutions: refund, store credit, exchange (replacement order with price difference handling).
- Refunds: granted refunds with lines, shipping, fees, manual amount, reason; execution via F16 per transaction (split), store credit (F13), gift card (F13), manual/offline; calculation honoring allocated order discounts and taxes (01 §6.1).
- Invoices, proformas and credit notes: numbering (F05 formats), generation via internal renderer, app or F24 invoicing connector; PDF asset (F09); sending.
- `order_event` timeline (enumerated types), notes, customer-visible notes.
- Unpaid order handling (bank transfer / COD / pay-later): due dates, reminders (via F19), expiry.
- Order search, filters, saved views (F25), picking & packing lists, bulk actions, exports (F23).
- Storefront order API: history, detail, status, tracking, invoice download, self-cancel, start return, reorder.
- `channel_order_settings`, `order_number_sequence` (generic document sequences for F05 formats and F10 transfers/stocktakes).
- Dashboard: orders list, order detail, fulfill dialog, refund dialog with preview, return screens, draft order editor, edit mode, settings.

### 1.3 Out of scope (v1) → `90-gaps`
- Subscriptions / recurring orders, B2B quotes & approval workflows, purchase-order numbers enforcement (a `metadata` field may carry PO numbers).
- Split payments orchestration logic (F16), tax calculation (F12), discount evaluation (F13) — F18 consumes them.
- Marketplace order ingestion specifics (F24 connectors create orders via `order.import`).
- Claims (insurance claims against carriers) — tracked as order notes only.
- Multi-currency orders (one currency per order = channel currency).

---

## 2. Dependencies

### 2.1 Requires

| Module | What F18 uses |
|---|---|
| F02 | Permissions, channel-restricted roles, audit log |
| F04 | Outbox events, webhooks, sync webhooks `order.calculate_taxes` (F12-owned contract), `order.filter_shipping_methods`, `order.assess_risk` (NEW, §9.10), `invoice.generate` (NEW, §9.10), apps, MCP, idempotency |
| F05 | `channel`, `number_formats` (order, draft_order, invoice, credit_note, return, fulfillment), `url_templates` (`order_status`, `order_payment`, `return_request`), `store_settings` (legal entity, address, VAT ids for invoices, timezone), `catalog_settings.order_pii_anonymize_after_days`, `ChannelSettingsProvider` |
| F07 | Variant/product snapshot op `product.snapshot_for_order_line`, `digital_download_link.issue/revoke_for_order_line`, `variant_channel_listing.cost_amount` |
| F09 | Private assets for invoices, packing slips, return photos |
| F10 | `inventory.allocate_order`, `hold_for_payment`, `allocate_lines`, `deallocate`, `reallocate`, `deduct_for_fulfillment`, `restock`, warehouse data, `stock.oversold`/`stock.backorder_covered` events |
| F12 | Tax engine for drafts/edits/refund tax breakdown (`order.calculate_taxes` when tax app), `tax_class` |
| F13 | Discount engine (drafts, edits), `commit_discounts(mode=edit)`, `release`, gift card `debit/credit/refundable_amount`, `gift_card.issue_for_refund`, purchase issuance, store credit `credit/debit/reverse_debit` |
| F14 | `customer`, `customer.resolve_for_order`, addresses, customer groups (draft pricing), GDPR erasure hooks |
| F15 | Checkout snapshot at completion (`checkout`, `checkout_line`, `checkout_discount`, `checkout_delivery`, `checkout_gift_card`), pricing pipeline engine (reused by drafts/edits), `checkout.create_from_order` (reorder) |
| F16 | `payment_transaction` (amounts per transaction), transaction events → order payment status, actions: charge/capture, cancel (void), refund request; `payment.create_order_payment_link`; mark-as-paid manual transaction; stored payment methods for off-session charge |
| F17 | Delivery options for drafts/edits, `F17.snapshot`, labels & return labels, tracking → `fulfillment.mark_shipped/mark_delivered`, `return.mark_in_transit/mark_arrived` |
| F19 | Transactional notifications (order confirmation, shipped, delivered, ready for pickup, cancelled, refund, return updates, invoice, payment reminder, payment link) via `notification_setting` |
| F24 | Invoicing connectors (e.g., Fakturownia, inFakt, wFirma, Xero), fraud connectors, WMS connectors (pending fulfillments) |

### 2.2 Consumed by

| Module | What it uses |
|---|---|
| F03 | `order.created`, `order.paid`, `order.refunded` for usage meters (orders, GMV) |
| F11 | `order.created` (co-purchase stats, post-purchase placements) |
| F13 | Redemption commit/release, gift card issuance triggers |
| F14 | Order history, verified-purchase reviews, customer stats, `order.reassign_customer` |
| F19 | All `order.*` events for journeys & transactional messages; conversion attribution |
| F20 | Earn/reversal on paid/fulfilled/cancelled/refunded/returned; `return_window_days` |
| F22 | Order facts, refunds, returns, discounts analytics |
| F23 | Order export/import (`order.import`) |
| F25 | Home widgets (to fulfill, to capture, returns to process, exceptions) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Order** | `sales_order` row representing a commercial agreement; immutable financial snapshot (changes only via explicit edit/cancel/refund operations, all logged). |
| **Draft order** | `sales_order` with `status = draft`, created by staff; priced live; no allocations; becomes an order on completion. |
| **Order number** | Human number rendered from F05 `number_formats.order` (e.g. `1042`, `PL-2026-000124`); drafts use `number_formats.draft_order` (`D-17`) until completion. |
| **Public token** | Random 22-char base62 secret identifying an order for guest access (`{order_token}` in URLs). |
| **Origin** | `checkout`, `draft`, `reissue` (replacement / exchange / reship), `import`, `api`. |
| **Line quantities** | `quantity` (ordered), `quantity_cancelled`, `quantity_fulfilled` (in active fulfillments with status ≥ fulfilled), `quantity_returned` (received in returns), `quantity_refunded` (refunded units). `quantity_to_fulfill = quantity − quantity_cancelled − quantity_fulfilled − quantity_in_pending_fulfillments`. |
| **Fulfillment** | A shipment/hand-over from one warehouse containing ≥ 1 line quantities; numbered `{order_number}-{seq}`. |
| **Granted refund** | `order_refund` row: the decision to give money back (lines/shipping/amount/reason) — executed via F16 transactions, store credit, gift card or recorded offline. |
| **Return (RMA)** | `order_return`: request to send items back; approved → received → completed with per-line resolution. |
| **Resolution** | What the customer gets for a returned line: `refund` (to original payment), `store_credit`, `exchange` (replacement item), `none` (e.g. rejected after inspection). |
| **Exchange order** | New order `origin = reissue`, `reissue_reason = exchange`, `original_order_id` set; returned value applied as exchange credit. |
| **Charge basis** | Amount the PSP transactions must cover: `total_gross − tenders − Σ succeeded original-payment refunds` (§8.3). |
| **Charge status** | `none`, `partial`, `full`, `overcharged` (charged vs charge basis). |
| **Authorize status** | `none`, `partial`, `full` ((authorized + charged) vs charge basis). |
| **Refund status** | `none`, `partial`, `full` (Σ succeeded refunds vs refundable total). |
| **Shipment status** | `not_applicable`, `none`, `partially_shipped`, `shipped`, `partially_delivered`, `delivered` (from fulfillments). |
| **Hold** | Flag blocking fulfillment and automatic capture (risk review, payment review, manual). |
| **Edit session** | `order_edit` staging area: changes are previewed (re-priced, taxed, balance computed) and committed atomically. |
| **Balance** | `amount_due = charge_basis − charged`; > 0 ⇒ customer owes; < 0 ⇒ overpaid (refund due). |
| **Credit note** | Invoice document of `kind = credit_note` correcting a previously issued invoice (refunds, edits). |
| **Packing slip / picking list** | PDF/CSV documents generated from fulfillments (packing) or from allocations of many orders (picking). |

---

## 4. User stories

### 4.1 Order manager / merchant admin
- US-F18-01 I see new orders with payment, fulfillment and risk status and can filter "Paid & unfulfilled in channel PL".
- US-F18-02 I confirm orders manually in my B2B channel before they are fulfilled.
- US-F18-03 I fulfill part of an order from Warsaw DC, buy an InPost label, and the customer gets a shipping email with tracking.
- US-F18-04 I fulfill the remaining items later from Kraków store.
- US-F18-05 I print picking lists for 40 orders grouped by bin location and packing slips per fulfillment.
- US-F18-06 I add a forgotten item to a paid order; the system shows that the customer owes 49 zł and sends a payment link.
- US-F18-07 I remove an out-of-stock item from a paid order; the system proposes a refund of that line incl. its share of the order discount.
- US-F18-08 I change the shipping address before fulfillment (allowed within the edit window).
- US-F18-09 I cancel an unpaid bank-transfer order after 7 days automatically (with 2 reminders sent).
- US-F18-10 I put a high-risk order on hold; it cannot be fulfilled or captured until I release it.
- US-F18-11 I issue an invoice automatically on payment via my invoicing connector, and a credit note on refund.

### 4.2 Support agent
- US-F18-12 I create a draft order for a phone customer with a custom price (reason "price match"), apply a voucher, choose shipping, and send a payment link.
- US-F18-13 I approve a customer's return request, issue a paperless InPost return code, and when the parcel arrives I inspect each item and refund or give store credit.
- US-F18-14 I process an exchange: customer returns size M and gets size L; price difference is charged/refunded automatically.
- US-F18-15 I refund shipping only as goodwill, with a reason.
- US-F18-16 I add internal notes and customer-visible notes to the order timeline.
- US-F18-17 I resend the order confirmation or invoice to the customer.

### 4.3 Marketer
- US-F18-18 I trigger a review-request journey when `order.fulfillment.delivered` fires; a win-back when an order is cancelled.

### 4.4 Developer / integrator
- US-F18-19 My WMS receives `order.fulfillment.created` (status pending), then confirms with tracking via API.
- US-F18-20 My ERP imports historical orders with fulfillments and payments without touching stock.
- US-F18-21 My fraud app scores orders via the `order.assess_risk` extension and can place holds.
- US-F18-22 My invoicing app implements `invoice.generate` and uploads PDFs.

### 4.5 Shopper
- US-F18-23 I see my orders, status, tracking, and download invoices in my account; as a guest I open the order via the emailed link.
- US-F18-24 I cancel my order within 30 minutes of placing it (if the store allows).
- US-F18-25 I start a return for 2 items within 30 days of delivery, choose reasons, upload photos, choose refund or store credit or exchange, and get a return label/QR code.
- US-F18-26 I reorder a past order into a new cart.

### 4.6 AI agent via MCP
- US-F18-27 "Fulfill all paid orders with only in-stock items from Warsaw DC and buy InPost labels" → `order_bulk_fulfill` (dry run, then execute).
- US-F18-28 "Refund 20 zł shipping on #1042 because of delay" → `order_refund_create` with shipping amount.
- US-F18-29 "Why is #1042 partially returned?" → `order_get` + timeline summary.

---

## 5. Data model

All tables environment-scoped (01 T-1); orders are **never deleted** (except expired orders per `delete_expired_orders_after_days` and discarded drafts — see BR-F18-08/09). Money columns: `numeric(19,4)` in the order `currency`, rounded per 01 §6.1. "＋ standard columns" per 01 §4.

### 5.1 `sales_order` (prefix `ord`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| number | text | Y | | ≤ 32; unique `(environment_id, number) WHERE number IS NOT NULL` | Order number (NULL while draft) |
| draft_number | text | Y | | ≤ 32; unique per env when not null | Draft number (kept after completion for reference) |
| public_token | text | N | random 22-char base62 | unique per env | Guest access token `{order_token}`; regenerable |
| status | text enum(`draft`,`unconfirmed`,`unfulfilled`,`partially_fulfilled`,`fulfilled`,`partially_returned`,`returned`,`cancelled`,`expired`) | N | | §7.1 | |
| origin | text enum(`checkout`,`draft`,`reissue`,`import`,`api`) | N | | | |
| reissue_reason | text enum(`replacement`,`exchange`,`reship`) | Y | | required iff origin = reissue | |
| original_order_id | uuid | Y | | FK → sales_order.id | Source order of reissue/exchange |
| source_return_id | uuid | Y | | FK → order_return.id | Exchange: return that produced it |
| channel_id | uuid | N | | FK → channel.id (registry) | |
| checkout_id | uuid | Y | | FK → checkout.id ON DELETE SET NULL (registry) | |
| customer_id | uuid | Y | | FK → customer.id ON DELETE SET NULL (registry) | |
| customer_email | citext | Y | | RFC 5322 ≤ 254; required unless draft | Snapshot e-mail (guest or account) |
| customer_phone | text | Y | | E.164 | |
| customer_locale | text | N | channel default locale | BCP-47 | `language` of the order: notifications & translated snapshots |
| customer_note | text | Y | | ≤ 2 000 | Note from shopper at checkout |
| gift_message | text | Y | | ≤ 1 000 | Message for the recipient given at checkout (F15 `gift_message`) |
| purchase_order_number | text | Y | | ≤ 64 | The buyer's PO number given at checkout (F15) |
| customer_group_ids | uuid[] | N | `{}` | | Snapshot of customer groups at placement (pricing/eligibility audit) |
| billing_address | jsonb | Y | | Address VO (01 §5.1); required unless draft | Immutable snapshot (changed only via edit) |
| shipping_address | jsonb | Y | | Address VO; required when `requires_shipping` and delivery type = shipping/local_delivery | |
| requires_shipping | boolean | N | | | Any line with `is_shipping_required` |
| currency | char(3) | N | | = channel currency | |
| prices_entered_with_tax | boolean | N | | snapshot F12 `channel_tax_config` | Entered basis |
| display_gross_prices | boolean | N | | snapshot | |
| tax_exempt | boolean | N | false | | F12 exemption applied |
| tax_calculation_strategy | text enum(`flat_rates`,`tax_app`,`none`) | N | | snapshot | |
| tax_app_id | uuid | Y | | FK → app.id | |
| tax_error | text | Y | | ≤ 1 000 | Last tax calculation error (drafts/edits) |
| undiscounted_subtotal_net_amount | numeric(19,4) | N | 0 | | Σ line `undiscounted_total_price_net` |
| undiscounted_subtotal_gross_amount | numeric(19,4) | N | 0 | | |
| subtotal_net_amount | numeric(19,4) | N | 0 | | Σ line `line_subtotal_net` (after line-level discounts, before order-level) |
| subtotal_gross_amount | numeric(19,4) | N | 0 | | |
| order_discount_amount | numeric(19,4) | N | 0 | ≥ 0 | Σ order-scope discounts (entered basis) |
| line_discount_amount | numeric(19,4) | N | 0 | ≥ 0 | Σ line-scope discounts (entered basis) |
| undiscounted_shipping_net_amount | numeric(19,4) | N | 0 | | |
| undiscounted_shipping_gross_amount | numeric(19,4) | N | 0 | | |
| shipping_net_amount | numeric(19,4) | N | 0 | | After shipping discounts |
| shipping_gross_amount | numeric(19,4) | N | 0 | | |
| shipping_discount_amount | numeric(19,4) | N | 0 | | |
| shipping_tax_rate | numeric(7,4) | N | 0 | | |
| shipping_tax_amount | numeric(19,4) | N | 0 | | |
| shipping_tax_class_id | uuid | Y | | FK → tax_class.id | |
| shipping_tax_class_name | text | Y | | snapshot | |
| total_net_amount | numeric(19,4) | N | 0 | | Σ line total_net + shipping_net |
| total_gross_amount | numeric(19,4) | N | 0 | | Σ line total_gross + shipping_gross |
| total_tax_amount | numeric(19,4) | N | 0 | | Σ line tax + shipping tax |
| undiscounted_total_net_amount | numeric(19,4) | N | 0 | | |
| undiscounted_total_gross_amount | numeric(19,4) | N | 0 | | |
| total_discount_amount | numeric(19,4) | N | 0 | | line + order + shipping discounts |
| gift_card_tender_amount | numeric(19,4) | N | 0 | ≥ 0 | Σ gift cards applied (net of reversals) |
| store_credit_tender_amount | numeric(19,4) | N | 0 | ≥ 0 | Σ store credit applied (net of reversals) |
| exchange_credit_tender_amount | numeric(19,4) | N | 0 | ≥ 0 | Exchange credit applied to an exchange order (§8.13; F18.12 as built, in place of an F16 `exchange_credit` transaction) |
| draft_state | jsonb | Y | | | Drafts only: attached voucher codes, manual order discount, chosen delivery, last pricing warnings (F18.4 as built) |
| total_authorized_amount | numeric(19,4) | N | 0 | | Cache Σ F16 `authorized_amount` |
| total_charged_amount | numeric(19,4) | N | 0 | | Cache Σ F16 `charged_amount` (net of refunds) |
| total_refunded_amount | numeric(19,4) | N | 0 | | Σ succeeded `order_refund.amount` (all methods) |
| total_refund_pending_amount | numeric(19,4) | N | 0 | | Σ pending refunds |
| total_granted_refund_amount | numeric(19,4) | N | 0 | | Σ non-cancelled, non-failed refunds |
| charge_basis_amount | numeric(19,4) | N | 0 | | §8.3 |
| amount_due | numeric(19,4) | N | 0 | | `charge_basis − total_charged` (negative = overpaid) |
| charge_status | text enum(`none`,`partial`,`full`,`overcharged`) | N | `none` | | |
| authorize_status | text enum(`none`,`partial`,`full`) | N | `none` | | |
| refund_status | text enum(`none`,`partial`,`full`) | N | `none` | | |
| shipment_status | text enum(`not_applicable`,`none`,`partially_shipped`,`shipped`,`partially_delivered`,`delivered`) | N | `none` | | |
| payment_method_summary | text | Y | | ≤ 100 | e.g. "Visa •4242", "BLIK", "Bank transfer" (from latest transaction) |
| payment_due_at | timestamptz | Y | | | For unpaid orders (bank transfer/COD/pay later/edit balance) |
| payment_reminders_sent | smallint | N | 0 | | |
| payment_overdue_at | timestamptz | Y | | | Set when `payment_due_at` passed with a partial payment and `order.payment_overdue` was emitted (once per due date; cleared when the due date changes) |
| delivery_type | text enum(`shipping`,`collection_point`,`pickup_point`,`local_delivery`,`external`,`none`) | N | `none` | | `none` = no shippable lines |
| shipping_method_id | uuid | Y | | FK → shipping_method.id ON DELETE SET NULL | |
| shipping_method_name | text | Y | | snapshot (translated in order locale) | |
| collection_point_warehouse_id | uuid | Y | | FK → warehouse.id | Click & collect |
| delivery_snapshot | jsonb | Y | | F17 `snapshot()` (method, carrier, service, pickup point, estimate, price, external app ids) | |
| promised_delivery_min_on | date | Y | | | From estimate |
| promised_delivery_max_on | date | Y | | | |
| total_weight_grams | numeric(12,3) | N | 0 | | Σ shippable line weights |
| lines_count | integer | N | 0 | | Cache |
| items_quantity | integer | N | 0 | | Cache Σ (quantity − cancelled) |
| risk_level | text enum(`unknown`,`low`,`medium`,`high`) | N | `unknown` | | |
| risk_score | numeric(5,2) | Y | | 0–100 | |
| risk_signals | jsonb | N | `'[]'` | `[{code, label, severity, source}]` ≤ 50 | AVS/CVV mismatch, proxy IP, velocity… |
| risk_provider | text | Y | | | App/connector name |
| is_on_hold | boolean | N | false | | |
| hold_reason | text enum(`risk_review`,`payment_review`,`address_verification`,`customer_request`,`stock_issue`,`manual`) | Y | | required when on hold | |
| hold_note | text | Y | | ≤ 1 000 | |
| held_at | timestamptz | Y | | | |
| held_by_type / held_by_id | actor_ref | Y | | | |
| tags | text[] | N | `{}` | ≤ 50 tags, each 1–64 chars `[\p{L}\p{N} _\-:]` lowercase-normalized | |
| is_test | boolean | N | false | | Placed in test mode payments or non-production env (F22 excludes) |
| client_ip | inet | Y | | | For fraud checks; anonymized with PII |
| client_user_agent | text | Y | | ≤ 512 | |
| placed_at | timestamptz | Y | | | When it became a non-draft order |
| confirmed_at | timestamptz | Y | | | |
| paid_at | timestamptz | Y | | | First time charge_status reached `full` |
| fulfilled_at | timestamptz | Y | | | Status reached `fulfilled` |
| delivered_at | timestamptz | Y | | | shipment_status reached `delivered` |
| cancelled_at | timestamptz | Y | | | |
| cancel_reason | text enum(`customer_request`,`payment_failed`,`payment_expired`,`fraud`,`out_of_stock`,`duplicate`,`staff_other`,`edit_removed_all`) | Y | | | |
| cancel_note | text | Y | | ≤ 1 000 | |
| expired_at | timestamptz | Y | | | |
| draft_expires_at | timestamptz | Y | | | Drafts only |
| prices_frozen_until | timestamptz | Y | | | Drafts: line prices not re-fetched before this time |
| draft_complete_on_payment | boolean | N | false | | Draft converts when the payment link is paid |
| payment_link_sent_at | timestamptz | Y | | | |
| next_fulfillment_seq | integer | N | 1 | | Per-order fulfillment numbering (F05 `fulfillment` format, reset per_order) |
| edit_count | integer | N | 0 | | |
| last_edited_at | timestamptz | Y | | | |
| anonymized_at | timestamptz | Y | | | GDPR/PII anonymization done |
| external_reference | text | Y | | unique per env when not null | ERP/marketplace order id |
| ＋ standard columns | | | | | `version` used for optimistic locking on every mutation |

Indexes:
- `ux_order_number (environment_id, number) WHERE number IS NOT NULL`; `ux_order_token (environment_id, public_token)`; `ux_order_extref`.
- `ix_order_list (environment_id, channel_id, placed_at DESC)`; `ix_order_status (environment_id, status, placed_at DESC)`.
- `ix_order_customer (environment_id, customer_id, placed_at DESC)`; `ix_order_email (environment_id, customer_email)`.
- `ix_order_payment (environment_id, charge_status, status)`; `ix_order_due (environment_id, payment_due_at) WHERE charge_status IN ('none','partial') AND status NOT IN ('cancelled','expired','draft')`.
- `ix_order_hold (environment_id) WHERE is_on_hold`; `ix_order_tags USING GIN (tags)`; `ix_order_draft_exp (environment_id, draft_expires_at) WHERE status = 'draft'`.
- `ix_order_checkout (environment_id, checkout_id) UNIQUE WHERE checkout_id IS NOT NULL AND origin = 'checkout'` (one order per checkout — idempotent completion).
- Full-text search document (F22 admin index): number, draft_number, customer_email, names, phone, address city/postal/street, SKUs, tracking numbers, external_reference, tags.

### 5.2 `order_line` (prefix `orl`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| sort | integer | N | 0 | | Display order |
| checkout_line_id | uuid | Y | | (no FK; checkout may be purged) | Origin line (F10 reservation mapping) |
| variant_id | uuid | Y | | FK → product_variant.id ON DELETE SET NULL (registry) | |
| product_id | uuid | Y | | FK → product.id ON DELETE SET NULL | |
| product_type_kind | text enum(`standard`,`gift_card`,`digital`,`bundle`,`service`) | N | | snapshot | |
| product_name | text | N | | ≤ 250 snapshot (default locale) | |
| variant_name | text | N | `''` | ≤ 255 snapshot | |
| translated_product_name | text | Y | | snapshot in `customer_locale` | |
| translated_variant_name | text | Y | | | |
| sku | text | Y | | snapshot | |
| gtin | text | Y | | snapshot | |
| attributes | jsonb | N | `'[]'` | `[{attribute_id, slug, name, values: [{id, slug, label}]}]` ≤ 50 | Variant-selection + key attributes snapshot |
| category_name | text | Y | | snapshot (F08 primary category) | |
| brand_name | text | Y | | snapshot | |
| thumbnail_asset_id | uuid | Y | | FK → asset.id ON DELETE SET NULL | Image at order time |
| is_shipping_required | boolean | N | | snapshot | |
| is_gift_card | boolean | N | false | | kind = gift_card |
| is_gift | boolean | N | false | | Free gift reward line (F13) |
| is_preorder | boolean | N | false | | Snapshot at placement |
| preorder_ships_on | date | Y | | | |
| bundle_parent_line_id | uuid | Y | | FK → order_line.id | Component line of a bundle (registry) |
| weight_grams | numeric(12,3) | Y | | unit weight snapshot | |
| quantity | integer | N | | 1–100 000 | Ordered |
| quantity_cancelled | integer | N | 0 | ≤ quantity | |
| quantity_fulfilled | integer | N | 0 | ≤ quantity − cancelled | Units in fulfillments with status `fulfilled`,`shipped`,`ready_for_pickup`,`delivered` |
| quantity_in_pending_fulfillments | integer | N | 0 | | Units in `waiting_for_approval`/`pending` fulfillments |
| quantity_returned | integer | N | 0 | ≤ quantity_fulfilled | Received in returns |
| quantity_refunded | integer | N | 0 | ≤ quantity_fulfilled | Fulfilled units covered by succeeded line refunds (cancellation refunds excluded) |
| quantity_allocated | integer | N | 0 | | Cache from F10 |
| quantity_backordered | integer | N | 0 | | Cache from F10 |
| undiscounted_unit_price_net_amount | numeric(19,4) | N | | | Step 1 price (price list or listing) |
| undiscounted_unit_price_gross_amount | numeric(19,4) | N | | | |
| undiscounted_total_price_net_amount | numeric(19,4) | N | | | × quantity |
| undiscounted_total_price_gross_amount | numeric(19,4) | N | | | |
| base_unit_price_amount | numeric(19,4) | N | | | Entered-basis price before line-level discounts (= undiscounted in entered basis) |
| unit_discount_amount | numeric(19,4) | N | 0 | | Per-unit line-level discount (entered basis) |
| unit_discount_type | text enum(`fixed`,`percentage`,`fixed_price`) | Y | | | Of the main line discount (display) |
| unit_discount_value | numeric(19,4) | Y | | | |
| unit_discount_reason | text | Y | | ≤ 255 | e.g. "Winter sale −20 %", "Price match" |
| unit_price_net_amount | numeric(19,4) | N | | | After line-level discounts (per unit, rounded §6.1(a)) |
| unit_price_gross_amount | numeric(19,4) | N | | | |
| line_subtotal_net_amount | numeric(19,4) | N | | | unit × quantity (before order-level allocation) |
| line_subtotal_gross_amount | numeric(19,4) | N | | | |
| order_discount_allocated_amount | numeric(19,4) | N | 0 | | Σ allocations of order-scope discounts (entered basis) |
| total_price_net_amount | numeric(19,4) | N | | | Final line total after all discounts (authoritative for refunds) |
| total_price_gross_amount | numeric(19,4) | N | | | |
| tax_rate | numeric(7,4) | N | 0 | | |
| tax_amount | numeric(19,4) | N | 0 | | = total_gross − total_net |
| tax_class_id | uuid | Y | | FK → tax_class.id ON DELETE SET NULL | |
| tax_class_name | text | Y | | snapshot | |
| tax_country | char(2) | Y | | | Country used for tax |
| unit_cost_amount | numeric(19,4) | Y | | | Cost snapshot (F07 `cost_amount`, channel currency) — F22 margin |
| is_price_overridden | boolean | N | false | | Staff custom price |
| price_override_reason | text | Y | | ≤ 255; required when overridden | |
| price_frozen_at | timestamptz | Y | | | Drafts: when price was fetched |
| ＋ standard columns | | | | | `metadata` holds line properties (engraving, gift card recipient data) |

Indexes: `(environment_id, order_id, sort)`; `(environment_id, variant_id)`; `(environment_id, product_id)`; `(environment_id, sku)`; `(order_id) WHERE quantity - quantity_cancelled - quantity_fulfilled - quantity_in_pending_fulfillments > 0` (unfulfilled lines).

Derived (API): `quantity_to_fulfill`, `quantity_refundable` (`quantity − quantity_cancelled − quantity_refunded` capped by policy), `fulfillment_status` (`unfulfilled|partially_fulfilled|fulfilled|cancelled`), `unit_price_total_after_order_discount` (= total / qty, 4 dp, display only), `download_links` (F07), `issued_gift_card_ids` (F13).

### 5.3 `order_discount`

Persisted AppliedDiscount (01 §6.3, F13 §8.1.3), one row per record.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id ON DELETE CASCADE | |
| scope | text enum(`line`,`order`,`shipping`) | N | | | |
| order_line_id | uuid | Y | | FK → order_line.id ON DELETE CASCADE; required iff scope = line | |
| source | text enum(`promotion`,`voucher`,`bundle_offer`,`loyalty`,`manual`,`price_list`) | N | | | |
| source_id | uuid | Y | | promotion/voucher/loyalty_redemption/price_list id; NULL for manual | |
| promotion_rule_id | uuid | Y | | | |
| voucher_code | text | Y | | | |
| voucher_code_id | uuid | Y | | FK → voucher_code.id ON DELETE SET NULL | |
| discount_class | text enum(`catalogue`,`line`,`order`,`shipping`) | N | | | |
| promotion_type | text | Y | | | |
| name | text | N | | ≤ 255 | Default-locale name |
| translated_name | text | Y | | | In order locale |
| reason | text | Y | | ≤ 500 | Human explanation / manual reason |
| value_type | text enum(`fixed`,`percentage`,`fixed_price`) | N | | | |
| value | numeric(19,4) | N | | | |
| amount | numeric(19,4) | N | | ≥ 0 | Total discount granted |
| currency | char(3) | N | | | |
| allocations | jsonb | N | `'[]'` | `[{order_line_id, amount}]`; Σ = amount for order scope | |
| unit_amounts | jsonb | Y | | `[{order_line_id, units, unit_discount}]` | Per-unit breakdown (returns) |
| quantity_affected | integer | Y | | | |
| application_count | integer | Y | | | |
| is_gift_reward | boolean | N | false | | |
| created_at / updated_at | timestamptz | N | now() | | |
| created_by | actor_ref | Y | | | Manual discounts |

Index `(environment_id, order_id)`, `(environment_id, source, source_id)`.

### 5.4 `order_event`

Timeline; append-only except notes (editable by author within 24 h, keeps `edited_at`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| type | text enum (see §5.4.1) | N | | | |
| occurred_at | timestamptz | N | now() | | |
| actor_type / actor_id | actor_ref | N | | | |
| message | text | Y | | ≤ 5 000 | Note text or rendered summary |
| is_customer_visible | boolean | N | false | | Shown in storefront order timeline (notes marked "visible to customer", status changes) |
| data | jsonb | N | `'{}'` | type-specific schema | |
| fulfillment_id | uuid | Y | | FK → order_fulfillment.id | |
| return_id | uuid | Y | | FK → order_return.id | |
| refund_id | uuid | Y | | FK → order_refund.id | |
| invoice_id | uuid | Y | | FK → order_invoice.id | |
| transaction_id | uuid | Y | | FK → payment_transaction.id | |
| message_id | uuid | Y | | FK → message.id (F19) | |
| related_order_id | uuid | Y | | FK → sales_order.id | Reissue/exchange links |
| edited_at | timestamptz | Y | | | Notes only |
| deleted_at | timestamptz | Y | | | Notes only (soft) |

Indexes: `(environment_id, order_id, occurred_at)`; `(environment_id, type, occurred_at DESC)`.

#### 5.4.1 Event types

| Group | Types (`data` keys) |
|---|---|
| Lifecycle | `draft_created` {source: staff|api|from_order}, `draft_created_from_replace` {original_order_id}, `draft_updated` {changes}, `placed` {origin}, `placed_from_draft`, `placed_automatically_from_paid_checkout`, `imported` {source}, `confirmed` {mode: auto|manual}, `expired` {reason}, `cancelled` {reason, note, lines?: [{line_id, qty}]}, `status_changed` {from, to}, `reissued` {new_order_id, reason}, `channel_migrated` {from, to} |
| Lines & edits | `lines_added` {lines: [{line_id, sku, qty}]}, `lines_removed`, `line_quantity_changed` {line_id, from, to}, `line_price_overridden` {line_id, from, to, reason}, `line_variant_deleted` {line_id}, `edit_committed` {edit_id, summary, total_before, total_after, balance}, `edit_discarded` {edit_id}, `address_updated` {kind: billing|shipping, before, after}, `delivery_changed` {before, after}, `customer_changed` {from, to}, `email_changed` |
| Discounts | `discount_added` {discount_id, source, amount}, `discount_updated`, `discount_removed`, `discount_automatically_updated` {before, after}, `voucher_applied` {code}, `voucher_removed` |
| Payment | `payment_authorized` {transaction_id, amount}, `payment_charged`, `payment_charge_requested`, `payment_failed` {reason}, `payment_voided`, `payment_cancel_requested`, `payment_refund_requested`, `payment_refunded`, `payment_refund_failed`, `marked_as_paid` {transaction_reference, amount}, `fully_paid`, `overcharged` {amount}, `payment_link_sent` {url_hash, amount}, `payment_reminder_sent` {n}, `payment_due_changed` {from, to}, `transaction_event` {transaction_id, type, amount, psp_reference} |
| Stock | `oversold_items` {lines: [{line_id, qty, warehouse_id}]}, `allocation_changed` {line_id, from_wh, to_wh, qty}, `backorder_covered` {line_id, qty} |
| Fulfillment | `fulfillment_created` {fulfillment_id, number, warehouse_id, lines, status}, `fulfillment_awaits_approval`, `fulfillment_approved`, `fulfillment_fulfilled` (stock deducted), `fulfillment_cancelled` {restock, warehouse_id}, `fulfillment_restocked_items` {lines}, `tracking_updated` {fulfillment_id, tracking_number, carrier}, `label_purchased` {label_id, carrier, tracking_number, cost}, `label_voided`, `shipped` {fulfillment_id, source}, `ready_for_pickup` {fulfillment_id, pickup_code_hint}, `delivered` {fulfillment_id, source}, `picked_up` {fulfillment_id, by}, `shipment_exception` {fulfillment_id, reason}, `shipment_returned_to_sender`, `digital_links_issued` {line_ids}, `gift_cards_issued` {gift_card_ids (masked)} |
| Returns | `return_requested` {return_id, number, lines}, `return_approved`, `return_rejected` {reason}, `return_label_issued` {label_id}, `return_in_transit`, `return_arrived`, `return_received` {lines, conditions}, `return_items_restocked` {lines, warehouse_id}, `return_completed` {resolutions}, `return_cancelled`, `exchange_order_created` {new_order_id} |
| Refunds | `refund_granted` {refund_id, amount, method, lines, shipping}, `refund_updated`, `refund_requested`, `refund_succeeded`, `refund_failed` {reason}, `refund_cancelled`, `store_credit_issued` {amount}, `gift_card_refund_issued` {gift_card_id masked} |
| Documents | `invoice_requested` {kind}, `invoice_generated` {invoice_id, number}, `invoice_failed`, `invoice_updated`, `invoice_sent` {to}, `invoice_voided`, `packing_slip_generated` |
| Communication | `email_sent` {template_key, to, message_id}, `notification_failed` {template_key, error}, `note_added` {visibility}, `note_updated`, `note_deleted`, `customer_viewed_order` (storefront, throttled 1/day) |
| Risk | `risk_assessed` {level, score, provider, signals}, `hold_placed` {reason, note}, `hold_released` {note} |
| External | `external_service_notification` {app_id, title, message, url?} (apps post timeline items) , `metadata_updated` {keys} |

### 5.5 `order_fulfillment` (prefix `ful`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| number | text | N | | unique per env; rendered from F05 `fulfillment` format (default `{order_number}-{seq}`) | |
| sequence | integer | N | | ≥ 1; unique `(order_id, sequence)` | |
| status | text enum(`waiting_for_approval`,`pending`,`fulfilled`,`shipped`,`ready_for_pickup`,`delivered`,`cancelled`) | N | | §7.2 | |
| warehouse_id | uuid | Y | | FK → warehouse.id (registry); NULL only for non-stock fulfillments (digital/gift card/service) | |
| delivery_type | text enum(`shipping`,`collection_point`,`pickup_point`,`local_delivery`,`digital`,`none`) | N | | | |
| source | text enum(`manual`,`auto_digital`,`auto_gift_card`,`auto_service`,`wms`,`api`,`import`) | N | `manual` | | |
| carrier | text | Y | | ≤ 40 | Carrier key (F17) or free text |
| tracking_number | text | Y | | ≤ 100 | Master tracking number |
| tracking_url | text | Y | | ≤ 2 000 | |
| shipping_method_name | text | Y | | snapshot | |
| pickup_code | text | Y | | 6 digits; C&C only | Code shopper shows at pickup (stored hashed? no: needed in emails; stored plaintext, masked in UI) |
| picked_up_by_name | text | Y | | ≤ 200 | |
| notify_customer | boolean | N | true | | |
| stock_exceeded | boolean | N | false | | Created with `allow_stock_to_be_exceeded` |
| total_weight_grams | numeric(12,3) | Y | | | |
| packing_slip_asset_id | uuid | Y | | FK → asset.id | Last generated |
| approved_at | timestamptz | Y | | | |
| approved_by_type / approved_by_id | actor_ref | Y | | | |
| fulfilled_at | timestamptz | Y | | | Stock deducted |
| shipped_at | timestamptz | Y | | | |
| ready_for_pickup_at | timestamptz | Y | | | |
| delivered_at | timestamptz | Y | | | |
| cancelled_at | timestamptz | Y | | | |
| cancel_reason | text | Y | | ≤ 500 | |
| restocked_warehouse_id | uuid | Y | | FK → warehouse.id | On cancel with restock |
| external_reference | text | Y | | unique per env when not null | WMS shipment id |
| ＋ standard columns | | | | | |

Indexes: `ux_ful_number (environment_id, number)`; `(environment_id, order_id, sequence)`; `(environment_id, status, created_at)`; `(environment_id, warehouse_id, status)`; `(environment_id, tracking_number)`.

### 5.6 `order_fulfillment_line`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| fulfillment_id | uuid | N | | FK → order_fulfillment.id ON DELETE CASCADE | |
| order_line_id | uuid | N | | FK → order_line.id; unique `(fulfillment_id, order_line_id)` | |
| quantity | integer | N | | > 0 | |
| quantity_returned | integer | N | 0 | ≤ quantity | Cache from received return lines |
| stock_id | uuid | Y | | FK → stock.id | Row deducted (F10) |
| created_at | timestamptz | N | now() | | |

### 5.7 `order_return` (prefix `ret`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| number | text | N | | unique per env; F05 `return` format (default `R-{seq:4}`) | |
| status | text enum(`requested`,`approved`,`rejected`,`in_transit`,`received`,`completed`,`cancelled`) | N | | §7.3 | |
| requested_by | text enum(`customer`,`staff`,`api`) | N | | | |
| return_method | text enum(`label`,`paperless_code`,`own_shipping`,`in_store`,`courier_pickup`,`keep_item`) | N | `label` | | `keep_item` = refund without return ("returnless") |
| return_warehouse_id | uuid | Y | | FK → warehouse.id; required unless `keep_item` | Where goods go |
| return_shipping_paid_by | text enum(`customer`,`merchant`) | N | | resolved from settings/reasons | |
| return_shipping_fee_amount | numeric(19,4) | N | 0 | | Deducted from refund when customer pays |
| restocking_fee_amount | numeric(19,4) | N | 0 | | Deducted from refund |
| currency | char(3) | N | | | |
| items_value_amount | numeric(19,4) | N | 0 | | Σ refundable value of approved lines (§8.12) |
| customer_comment | text | Y | | ≤ 2 000 | |
| staff_note | text | Y | | ≤ 2 000 | Internal |
| rejection_reason | text | Y | | ≤ 1 000 | Shown to customer |
| return_deadline_at | timestamptz | Y | | | Ship-by deadline after approval (default +14 days) |
| deadline_reminded_at | timestamptz | Y | | | When the customer was reminded of the deadline (once) |
| exchange_order_id | uuid | Y | | FK → sales_order.id | |
| requested_at | timestamptz | N | now() | | |
| approved_at | timestamptz | Y | | | |
| approved_by_type / approved_by_id | actor_ref | Y | | | |
| rejected_at | timestamptz | Y | | | |
| in_transit_at | timestamptz | Y | | | |
| arrived_at | timestamptz | Y | | | Carrier delivered to warehouse (F17) |
| received_at | timestamptz | Y | | | All items inspected |
| completed_at | timestamptz | Y | | | |
| cancelled_at | timestamptz | Y | | | |
| ＋ standard columns | | | | | |

Indexes: `ux_ret_number`; `(environment_id, order_id)`; `(environment_id, status, requested_at DESC)`; `(environment_id, return_warehouse_id, status)`.

### 5.8 `order_return_line`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| return_id | uuid | N | | FK → order_return.id ON DELETE CASCADE | |
| order_line_id | uuid | N | | FK → order_line.id | |
| fulfillment_line_id | uuid | Y | | FK → order_fulfillment_line.id | Which shipment the items came from |
| quantity_requested | integer | N | | > 0 | |
| quantity_approved | integer | N | 0 | ≤ requested | |
| quantity_received | integer | N | 0 | ≤ approved | |
| quantity_restocked | integer | N | 0 | ≤ received | |
| reason_id | uuid | Y | | FK → return_reason.id | |
| reason_comment | text | Y | | ≤ 1 000 | |
| photo_asset_ids | uuid[] | N | `{}` | ≤ 5, FK → asset.id | Customer photos |
| condition | text enum(`unopened`,`like_new`,`used`,`damaged`,`defective`,`wrong_item`,`missing_parts`,`not_received`) | Y | | set at inspection | |
| inspection_note | text | Y | | ≤ 1 000 | |
| restock_decision | text enum(`restock`,`do_not_restock`) | Y | | set at inspection; default from reason | |
| restock_warehouse_id | uuid | Y | | FK → warehouse.id; default return warehouse | |
| resolution | text enum(`refund`,`store_credit`,`exchange`,`none`) | N | `refund` | ∈ channel allowed resolutions | |
| exchange_variant_id | uuid | Y | | FK → product_variant.id; required iff resolution = exchange | |
| exchange_quantity | integer | Y | | ≥ 1 | |
| exchange_order_line_id | uuid | Y | | FK → order_line.id | Line in exchange order |
| refund_line_id | uuid | Y | | FK → order_refund_line.id | |
| value_amount | numeric(19,4) | N | 0 | | Refundable value for approved qty (§8.12) |
| created_at / updated_at | timestamptz | N | now() | | |

### 5.9 `return_reason`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| code | text | N | | `^[a-z0-9_]{2,64}$`; unique per env | |
| name | text [T] | N | | 1–100 | Customer-facing label |
| description | text [T] | Y | | ≤ 500 | |
| applies_to | text enum(`return`,`refund`,`both`) | N | `return` | | Where the reason can be picked: return requests (staff & storefront) and/or staff refunds (`order_refund.reason_id`) |
| fault | text enum(`customer`,`merchant`,`carrier`,`neutral`) | N | `customer` | | Drives who pays return shipping (`by_reason` policy) |
| requires_comment | boolean | N | false | | |
| requires_photo | boolean | N | false | | |
| default_restock_decision | text enum(`restock`,`do_not_restock`) | N | `restock` | | |
| is_customer_selectable | boolean | N | true | | Staff-only reasons when false |
| is_active | boolean | N | true | | |
| sort | integer | N | 0 | | |
| ＋ standard columns | | | | | |

Seeds: `changed_mind` (customer, restock), `size_too_small` (customer), `size_too_large` (customer), `not_as_described` (merchant), `damaged_in_transit` (carrier, do_not_restock, photo required), `defective` (merchant, do_not_restock, photo required), `wrong_item_sent` (merchant), `arrived_late` (carrier), `better_price_found` (customer), `other` (neutral, comment required).

### 5.10 `return_reason_translation` — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| return_reason_id | uuid | N | | PK part; FK → return_reason.id ON DELETE CASCADE | |
| locale | text | N | | PK part | |
| name | text | Y | | ≤ 100 | |
| description | text | Y | | ≤ 500 | |
| translated_by | text enum(`human`,`machine`) | N | `human` | | |
| status | text enum(`draft`,`published`) | N | `published` | | |
| source_hash | text | N | | | |
| updated_at | timestamptz | N | now() | | |

### 5.11 `order_refund` (prefix `rfd`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| status | text enum(`granted`,`pending`,`succeeded`,`failed`,`cancelled`) | N | `granted` | §7.4 | |
| method | text enum(`original_payment`,`store_credit`,`gift_card`,`manual`) | N | | | `manual` = offline (bank transfer/cash), recorded by staff |
| currency | char(3) | N | | | |
| lines_amount | numeric(19,4) | N | 0 | | Σ refund lines (gross) |
| shipping_amount | numeric(19,4) | N | 0 | ≤ refundable shipping | |
| fees_amount | numeric(19,4) | N | 0 | ≤ 0 | Deductions: restocking & return shipping fees (negative) |
| adjustment_amount | numeric(19,4) | N | 0 | | Manual ± adjustment vs computed |
| amount | numeric(19,4) | N | | > 0; = lines + shipping + fees + adjustment | Total refund |
| amount_net | numeric(19,4) | N | | | Net portion (credit note) |
| tax_amount | numeric(19,4) | N | | | Tax portion |
| store_credit_bonus_amount | numeric(19,4) | N | 0 | | Extra credit when customer chooses store credit (setting) — not part of `amount` |
| is_settlement | boolean | N | false | | Settles value already removed from the order total (partial cancellation §8.8, edit balance §8.11): excluded from the remaining-refundable cap and from `refunded_to_original` (§8.3) |
| reason | text | Y | | ≤ 1 000 | Free text shown internally (and to customer if `reason_customer_visible`) |
| reason_code | text enum(`return`,`cancellation`,`order_edit`,`goodwill`,`shipping_delay`,`damaged`,`price_adjustment`,`duplicate_charge`,`fraud`,`other`) | N | `other` | | Reporting (system category) |
| reason_id | uuid | Y | | FK → return_reason.id; reason `applies_to` ∈ (refund, both) | Merchant-defined refund reason (Saleor parity: configurable refund reasons); required for manual refunds when `channel_order_settings.require_refund_reason` |
| reason_customer_visible | boolean | N | false | | |
| return_id | uuid | Y | | FK → order_return.id | |
| edit_id | uuid | Y | | FK → order_edit.id | Edit balance refunds |
| transaction_id | uuid | Y | | FK → payment_transaction.id (registry); primary transaction for `original_payment` | |
| transaction_allocations | jsonb | N | `'[]'` | `[{transaction_id, amount, status: pending|succeeded|failed, psp_reference?, transaction_event_id?, failure_reason?}]` | Split over several transactions |
| gift_card_id | uuid | Y | | FK → gift_card.id | Target card (method gift_card: original tender card or newly issued) |
| store_credit_transaction_id | uuid | Y | | FK → store_credit_transaction.id | |
| manual_reference | text | Y | | ≤ 200 | Bank transfer reference for `manual` |
| credit_note_id | uuid | Y | | FK → order_invoice.id | |
| notify_customer | boolean | N | true | | |
| requested_at | timestamptz | Y | | | Sent for execution |
| completed_at | timestamptz | Y | | | succeeded/failed |
| failure_reason | text | Y | | ≤ 1 000 | |
| idempotency_key | text | Y | | unique per env when not null | |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, order_id, created_at)`; `(environment_id, status)`; `(environment_id, transaction_id)`; `(environment_id, return_id)`.

### 5.12 `order_refund_line`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| refund_id | uuid | N | | FK → order_refund.id ON DELETE CASCADE | |
| order_line_id | uuid | N | | FK → order_line.id; unique `(refund_id, order_line_id)` | |
| quantity | integer | N | | ≥ 0 (0 = amount-only partial refund of a line) | |
| amount | numeric(19,4) | N | | ≥ 0 (0 for a free unit, e.g. a 100 % discounted line); ≤ line refundable remaining | Gross refund for the line |
| amount_net | numeric(19,4) | N | | | |
| tax_amount | numeric(19,4) | N | | | |
| is_amount_overridden | boolean | N | false | | Staff changed computed amount |
| is_cancellation | boolean | N | false | | Refund of cancelled (never fulfilled) units — does not increase `quantity_refunded` |
| reason | text | Y | | ≤ 500 | Per-line reason |
| return_line_id | uuid | Y | | FK → order_return_line.id | |
| created_at | timestamptz | N | now() | | |

### 5.13 `order_invoice` (prefix `oin`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id | |
| kind | text enum(`invoice`,`credit_note`,`proforma`) | N | | | |
| number | text | Y | | ≤ 64; unique `(environment_id, kind, number)`; set when issued | From F05 formats or provider |
| status | text enum(`requested`,`issued`,`failed`,`voided`) | N | `requested` | §7.5 | |
| provider | text enum(`internal`,`app`,`integration`,`manual_upload`,`external_url`) | N | | | |
| app_id | uuid | Y | | FK → app.id | |
| integration_connection_id | uuid | Y | | FK → integration_connection.id | |
| refund_id | uuid | Y | | FK → order_refund.id; credit notes | |
| corrects_invoice_id | uuid | Y | | FK → order_invoice.id; credit notes | |
| issued_on | date | Y | | | Issue date (store tz) |
| sale_date | date | Y | | | Date of supply (paid/fulfilled date per setting) |
| due_on | date | Y | | | Payment due (unpaid) |
| currency | char(3) | N | | | |
| total_net_amount | numeric(19,4) | Y | | | |
| total_tax_amount | numeric(19,4) | Y | | | |
| total_gross_amount | numeric(19,4) | Y | | | Negative for credit notes |
| content_snapshot | jsonb | Y | | seller, buyer, lines (name, qty, unit net, tax rate, net, tax, gross), shipping, tax summary per rate, payment info, notes | What the document contains (internal renderer & audit) |
| asset_id | uuid | Y | | FK → asset.id (private PDF) | |
| external_url | text | Y | | https ≤ 2 000 | Provider-hosted document |
| external_id | text | Y | | ≤ 200 | Provider id |
| error_message | text | Y | | ≤ 2 000 | |
| sent_at | timestamptz | Y | | | |
| sent_to | citext | Y | | | |
| sent_count | integer | N | 0 | | |
| voided_at | timestamptz | Y | | | |
| void_reason | text | Y | | ≤ 500 | |
| ＋ standard columns | | | | | |

Indexes: `ux_inv_number (environment_id, kind, number) WHERE number IS NOT NULL`; `(environment_id, order_id)`; `(environment_id, status, created_at)`.

### 5.14 `channel_order_settings`

1:1 per channel; implemented through F05 `ChannelSettingsProvider` (defaults by channel type: `b2b` ⇒ `auto_confirm_orders = false`; `pos` ⇒ fulfillment approval off, auto-fulfill on payment for pickup-in-store).

| Column | Type | Null | Default | Constraints | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | | |
| channel_id | uuid | N | | PK; FK → channel.id ON DELETE CASCADE | |
| auto_confirm_orders | boolean | N | true | | false ⇒ new orders `unconfirmed` until staff confirms |
| auto_confirm_requires_payment | boolean | N | false | | Auto-confirm only when `authorize_status = full` or charge full |
| hold_risk_level | text enum(`none`,`medium`,`high`) | N | `high` | | Auto-hold orders with risk ≥ level |
| risk_app_id | uuid | Y | | FK → app.id; app must subscribe to `order.assess_risk` | Exclusive risk-assessment app for this channel (NULL = built-in scoring only) |
| auto_fulfill_digital | boolean | N | true | | Create fulfillment for digital lines on payment (F07 `automatic_fulfillment` per content also must be true) |
| auto_fulfill_gift_cards | boolean | N | true | | Non-shippable gift cards fulfilled on payment |
| auto_fulfill_services | boolean | N | false | | |
| fulfillment_requires_approval | boolean | N | false | | New fulfillments start `waiting_for_approval` |
| use_pending_fulfillment_step | boolean | N | false | | Fulfillments start `pending` (WMS picks/packs, then confirms) |
| allow_unpaid_fulfillment | boolean | N | false | | Allow fulfilling when charge_status ≠ full (COD, B2B terms) |
| mark_shipped_on_label_purchase | boolean | N | true | | F17 |
| capture_on_fulfillment | boolean | N | false | | Request charge of authorized amount for fulfilled value (F16) |
| allow_mark_as_paid | boolean | N | true | | Staff "Mark as paid" (F16 manual transaction) |
| allow_unpaid_orders | boolean | N | false | | **Owner of the policy (03 R-05).** true ⇒ checkout may complete without full authorization/charge (bank transfer, COD, pay-by-link); F15 `completion_payment_requirement` becomes a read-through (`none` iff true). Unpaid orders then follow `unpaid_order_expiry_minutes` |
| unpaid_order_expiry_minutes | integer | Y | | 15–43 200 | Checkout-origin orders without full authorization/charge expire (bank transfer, pay-by-link); NULL = never |
| unpaid_reminder_offsets_minutes | integer[] | N | `{1440, 4320}` | each < expiry | Reminders before expiry/due (F19 template `order_payment_reminder`) |
| delete_expired_orders_after_days | integer | Y | 60 | 1–3 650 | Hard-delete expired orders (no payments) |
| draft_order_expiry_days | integer | Y | 30 | 1–365 | NULL = never |
| draft_line_price_freeze_hours | integer | N | 24 | 0–720 | Draft line prices reused within freeze period |
| include_draft_order_in_voucher_usage | boolean | N | false | | F13 counts draft redemptions |
| edit_window_minutes | integer | Y | | 1–525 600 | After placement, edits allowed for N minutes (staff with `orders:edit_override` bypass); NULL = until fully fulfilled |
| allow_edit_after_payment | boolean | N | true | | |
| edit_additional_payment_mode | text enum(`payment_link`,`charge_stored_method`,`increase_authorization`,`manual`) | N | `payment_link` | | How positive balance is collected |
| edit_refund_mode | text enum(`auto_refund`,`grant_only`) | N | `grant_only` | | Negative balance: refund immediately or create granted refund for review |
| customer_cancel_window_minutes | integer | Y | | 1–10 080 | Shopper self-cancel window; NULL = disabled |
| allow_customer_returns | boolean | N | true | | Storefront returns |
| return_window_days | integer | N | 30 | 0–3 650 | (F20 relies on it) |
| return_window_anchor | text enum(`delivered`,`fulfilled`,`placed`) | N | `delivered` | | Fallback to fulfilled when no delivery info |
| return_requires_approval | boolean | N | true | | false ⇒ customer requests auto-approved |
| require_refund_reason | boolean | N | false | | Staff must pick a refund reason (`applies_to` refund/both) for manual and goodwill refunds |
| allowed_return_resolutions | text[] | N | `{refund,store_credit,exchange}` | ⊆ {refund, store_credit, exchange} | |
| return_shipping_paid_by | text enum(`customer`,`merchant`,`by_reason`) | N | `by_reason` | | |
| return_shipping_fee_amount | numeric(19,4) | Y | | ≥ 0 | Deducted when customer pays and merchant provides label |
| restocking_fee_percent | numeric(7,4) | N | 0 | 0–100 | Of returned items' value (customer-fault reasons only) |
| return_label_mode | text enum(`none`,`manual`,`auto`) | N | `manual` | | F17 return labels on approval |
| return_label_carrier_account_id | uuid | Y | | FK → carrier_account.id | |
| return_label_service_code | text | Y | | | |
| default_return_warehouse_id | uuid | Y | | FK → warehouse.id | |
| return_ship_by_days | integer | N | 14 | 1–90 | Deadline after approval |
| non_returnable_rules | jsonb | N | `'{}'` | `{product_type_ids[], category_ids[], product_ids[], tags[] (product tags), exclude_discounted_over_percent?, exclude_gift_cards: true, exclude_digital: true}` | |
| store_credit_bonus_percent | numeric(7,4) | N | 0 | 0–100 | Bonus when choosing store credit |
| invoice_provider | text enum(`none`,`internal`,`app`,`integration`) | N | `none` | | |
| invoice_app_id | uuid | Y | | FK → app.id | |
| invoice_integration_connection_id | uuid | Y | | FK → integration_connection.id | |
| auto_issue_invoice_on | text enum(`never`,`order_placed`,`order_paid`,`order_fulfilled`) | N | `never` | | |
| auto_send_invoice | boolean | N | true | | Email invoice when issued |
| credit_note_on_refund | text enum(`never`,`auto`,`manual`) | N | `auto` | | Only when an invoice exists |
| proforma_for_unpaid | boolean | N | false | | Issue proforma for unpaid bank-transfer orders |
| updated_at | timestamptz | N | now() | | |
| updated_by | actor_ref | Y | | | |
| version | integer | N | 1 | | |

### 5.15 `order_number_sequence`

Generic document sequences (F05 §5.1.2 formats; also F10 `stock_transfer`, `stocktake`).

| Column | Type | Null | Default | Constraints | Description |
|---|---|---|---|---|---|
| environment_id | uuid | N | | PK part | |
| kind | text enum(`order`,`draft_order`,`invoice`,`credit_note`,`proforma`,`return`,`stock_transfer`,`stocktake`) | N | | PK part | `fulfillment` uses `sales_order.next_fulfillment_seq` (scope per order) |
| scope_key | text | N | `env` | PK part | `env` or channel id (`scope = channel`) |
| period_key | text | N | `all` | PK part | `all`, `2026`, `2026-12` per reset policy |
| next_value | bigint | N | | ≥ 1 | Next value to hand out |
| updated_at | timestamptz | N | now() | | |

Allocation is a single statement in the business transaction (§8.17). Gaps can occur only on transaction rollback (documented; invoices use `issued` numbering only at issuance to avoid gaps, BR-F18-71).

### 5.16 `order_edit` (prefix `oed`) — **NEW — not in registry**

Staged edit session.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7() | PK | |
| environment_id | uuid | N | | | |
| order_id | uuid | N | | FK → sales_order.id; unique `(order_id) WHERE status = 'open'` | One open session per order |
| status | text enum(`open`,`committed`,`discarded`,`expired`) | N | `open` | | |
| base_order_version | integer | N | | | Order version when opened; commit fails `CONFLICT` if changed |
| operations | jsonb | N | `'[]'` | ≤ 200 ops; schema §5.16.1 | Staged changes in order |
| preview | jsonb | Y | | | Last computed result: new lines/totals/taxes/discounts, stock problems, balance |
| reason | text | Y | | ≤ 500 | |
| notify_customer | boolean | N | true | | |
| reevaluate_discounts | boolean | N | false | | Staged option: run F13 again instead of rescaling (BR-F18-30) |
| recompute_shipping | boolean | N | false | | Staged option: price the shipping again |
| balance_action | jsonb | Y | | `{type: none|collect|refund, amount, mode}` chosen at commit | |
| expires_at | timestamptz | N | now() + 2 h | | |
| committed_at | timestamptz | Y | | | |
| ＋ standard columns | | | | | |

#### 5.16.1 Edit operations schema

```json
[
  { "op": "add_line", "variant_id": "var_…", "quantity": 1, "price_override": null, "reason": null },
  { "op": "update_quantity", "order_line_id": "orl_…", "quantity": 3 },
  { "op": "remove_line", "order_line_id": "orl_…" },
  { "op": "override_price", "order_line_id": "orl_…", "unit_price": "79.00", "reason": "Price match" },
  { "op": "add_manual_discount", "scope": "order", "value_type": "percentage", "value": "10", "reason": "Apology" },
  { "op": "remove_discount", "order_discount_id": "…" },
  { "op": "set_shipping_address", "address": { "…": "Address VO" } },
  { "op": "set_billing_address", "address": { "…": "Address VO" } },
  { "op": "set_delivery", "option_id": "shm_…", "pickup_point_id": "inpost:WAW23M", "price_override": null, "reason": null },
  { "op": "set_customer_email", "email": "new@example.com" }
]
```

### 5.17 Columns owned by other modules that F18 relies on (assumptions)

| Table.column / op | Owner | Expectation |
|---|---|---|
| `payment_transaction.order_id`, `authorized_amount`, `charged_amount` (net of refunds), `refunded_amount`, `refund_pending_amount`, `canceled_amount`, `available_actions`, `psp`, `method_details` | F16 | Aggregation source |
| F16 ops `transaction.request_charge`, `transaction.request_cancel`, `transaction.request_refund(transaction_id, amount, order_refund_id, lines?)`, `payment.create_order_payment_link(order_id, amount, expires_at)`, `payment.mark_as_paid(order_id, amount, reference)` (manual transaction), `payment.charge_stored_method(order_id, amount)` | F16 | |
| F16 event `payment.transaction.*` carrying `order_refund_id` in refund events | F16 | Matches allocations |
| `checkout_line.*`, `checkout_discount`, `checkout_delivery` (F17 snapshot), `checkout_gift_card`, `checkout.customer_note`, `gift_message`, `purchase_order_number`, `language`, `client_ip` | F15 | Snapshot contract §8.1 |
| `gift_card.issue_for_refund`, `gift_card.credit`, `gift_card.refundable_amount`, `store_credit.credit`, `store_credit.reverse_debit`, `commit_discounts(mode=edit)`, `release(order)` | F13 | |
| `digital_download_link.issue/revoke_for_order_line` | F07 | |
| F17 `snapshot`, `list_delivery_options(purpose=draft_order|order_edit)`, `purchase_return` | F17 | |
| `inventory.*` internal ops | F10 | F10 §9.9 |
| F05 `number_formats` & `store_settings.preview_number` renderer `render_number(kind, seq, ctx)` | F05 | |

### 5.18 Entity-relationship diagram

```mermaid
erDiagram
    channel ||--o{ sales_order : "sold in"
    channel ||--|| channel_order_settings : "settings"
    customer ||--o{ sales_order : "places"
    checkout ||--o| sales_order : "completes into"
    sales_order ||--o{ sales_order : "reissue / exchange"
    sales_order ||--|{ order_line : "lines"
    order_line ||--o{ order_line : "bundle components"
    product_variant ||--o{ order_line : "snapshot of"
    sales_order ||--o{ order_discount : "discounts"
    order_line ||--o{ order_discount : "line discounts"
    sales_order ||--o{ order_event : "timeline"
    sales_order ||--o{ order_fulfillment : "fulfillments"
    warehouse ||--o{ order_fulfillment : "ships from"
    order_fulfillment ||--|{ order_fulfillment_line : "lines"
    order_line ||--o{ order_fulfillment_line : ""
    order_fulfillment ||--o{ shipment_label : "labels (F17)"
    sales_order ||--o{ order_return : "returns"
    order_return ||--|{ order_return_line : "lines"
    order_line ||--o{ order_return_line : ""
    return_reason ||--o{ order_return_line : "reason"
    return_reason ||--o{ return_reason_translation : ""
    sales_order ||--o{ order_refund : "refunds"
    order_refund ||--o{ order_refund_line : "lines"
    order_line ||--o{ order_refund_line : ""
    payment_transaction ||--o{ order_refund : "executed via"
    order_return ||--o{ order_refund : "resolves"
    sales_order ||--o{ order_invoice : "documents"
    order_refund ||--o| order_invoice : "credit note"
    sales_order ||--o{ order_edit : "edit sessions"
    sales_order ||--o{ payment_transaction : "payments (F16)"
    order_line ||--o{ stock_allocation : "allocations (F10)"
```


---

## 6. Business rules & invariants

### 6.1 Orders — general
- **BR-F18-01** Every non-draft order has `number`, `customer_email`, `billing_address`, `placed_at`, ≥ 1 line. One order per checkout (`ux` on checkout_id): repeated completion returns the existing order (idempotent).
- **BR-F18-02** Snapshots are immutable: product/variant names, SKU, attributes, prices, taxes, discounts and addresses change **only** through edit operations (§8.7), each producing `order_event` entries and an `order.updated` event with `changes`.
- **BR-F18-03** Money invariants (per 01 §6.1): `total_gross = Σ line.total_price_gross + shipping_gross`; `total_net = Σ line.total_price_net + shipping_net`; `total_tax = total_gross − total_net`; `Σ order_discount(scope=order).allocations = Σ line.order_discount_allocated_amount`. Verified on every write (assertion; violation aborts with `INTERNAL_INVARIANT`).
- **BR-F18-04** Order currency = channel currency; never changes.
- **BR-F18-05** `customer_id` may be set later (guest claim/merge via `order.reassign_customer`); emits `order.updated` with `changes.customer_id`.
- **BR-F18-06** Tags normalized lowercase, unique per order; ≤ 50.
- **BR-F18-07** `public_token` gives read access to order detail, tracking, invoices (download), self-cancel and return start **only** together with the order email for sensitive actions (cancel/return require `email` match or customer auth).
- **BR-F18-08** Orders are never deleted, except: (a) `expired` orders without any successful payment transaction after `delete_expired_orders_after_days`; (b) drafts deleted by staff or expired (`draft_expires_at`). Deletion is hard delete with cascade of lines/discounts/events; emits `order.deleted` / `draft_order.deleted`.
- **BR-F18-09** Draft orders don't allocate stock, don't redeem vouchers (unless `include_draft_order_in_voucher_usage`), don't count in analytics/usage, and are invisible to the storefront.
- **BR-F18-10** Max 1 000 lines per order (01 §15); max quantity per line 100 000.

### 6.2 Status & orthogonal statuses
- **BR-F18-11** `status` is computed by `recompute_status` (§8.4) after every change to quantities, confirmation, cancellation or expiry; manual setting is impossible except `confirm`, `cancel`, `expire` operations.
- **BR-F18-12** `charge_status`, `authorize_status`, `refund_status`, `amount_due` recomputed (§8.3) on every F16 transaction event, refund status change, tender change and total change.
- **BR-F18-13** `order.paid` emitted once when `charge_status` first becomes `full` (sets `paid_at`); if it later drops (edit increased total) and returns to full, `order.paid` is not emitted again — `order.fully_paid_again` is not a thing; instead `order.updated` with `changes.charge_status`.
- **BR-F18-14** `shipment_status`: `not_applicable` if no shippable lines; derived from non-cancelled fulfillments with shipping/pickup types (§8.4).

### 6.3 Creation & confirmation
- **BR-F18-15** Order creation from checkout runs in one DB transaction with: F15 checkout completion, F13 `commit_discounts` + tender debits, F10 allocation (if `allocate_on = order_created`) or `hold_for_payment`, F14 `resolve_for_order`, number allocation, `order_event placed`. Any failure rolls back everything; F15 reports the error.
- **BR-F18-16** Initial status: `unconfirmed` if `auto_confirm_orders = false`, or `auto_confirm_requires_payment = true` and payment not yet full/authorized, or the order is put on hold by risk at creation; otherwise `unfulfilled` with `confirmed_at = placed_at` and `order.confirmed` emitted after `order.created`.
- **BR-F18-17** `order.confirm` (manual) requires status `unconfirmed` and not on hold (`ORDER_ON_HOLD`); transitions to `unfulfilled` (or further if already fulfilled via import).
- **BR-F18-18** Risk assessment (§8.15) runs after creation (async, ≤ 30 s); if `risk_level ≥ hold_risk_level` the order is put on hold (`hold_reason = risk_review`).
- **BR-F18-19** Hold blocks: fulfillment creation/approval, label purchase, automatic capture (`capture_on_fulfillment`, F16 auto-capture), auto-fulfill digital/gift cards. Hold does not block cancellation, refunds, edits, notes.

### 6.4 Drafts
- **BR-F18-20** Draft lines are priced through the F15 pricing pipeline in "draft mode" (customer's groups & price lists apply, channel listing must exist; unpublished/unavailable variants allowed with warning `VARIANT_NOT_AVAILABLE_IN_CHANNEL` unless listing missing → `VARIANT_NOT_IN_CHANNEL`). Prices re-fetched only after `draft_line_price_freeze_hours` (per line `price_frozen_at`) or on explicit "Refresh prices".
- **BR-F18-21** Custom line price (`override_price`) requires `price_override_reason` and permission `draft_orders:override_price`; it replaces step 1–3 unit price (01 §6.3) and the line is excluded from catalogue promotions (F13 sees `price_overridden`).
- **BR-F18-22** Manual discounts (line or order, fixed/percentage) require a reason; applied last in steps 3/4 by the F13 engine (F13 §8.6.4); max one manual order discount and one manual discount per line.
- **BR-F18-23** Completion requirements: customer email, billing address, ≥ 1 line, shipping address & delivery selection when shippable lines exist (or `delivery_type = none` with explicit "No shipping required" for staff — allowed only with `draft_orders:override_price`), successful tax calculation (fail-closed on tax app error, F04), stock check (warning or error per `allow_oversell` input).
- **BR-F18-24** Completion creates order `origin = draft`, allocates stock (respecting `allocate_on`), commits discounts (F13 with `is_draft_order` source), status per BR-F18-16 (drafts are considered staff-confirmed: `auto_confirm` ignored ⇒ `unfulfilled` unless held).
- **BR-F18-25** `draft_order.send_payment_link`: mode `complete_now` (complete draft, then send F16 order payment link for `amount_due`) or `complete_on_payment` (keep draft; payment link pays the draft; on successful charge/authorization the draft completes automatically — stock is checked at completion; shortage ⇒ order still created with backorder flags + staff alert).
- **BR-F18-26** Draft expiry: `draft_expires_at = created_at + draft_order_expiry_days` (refreshed on each edit); expiry job deletes expired drafts unless a payment link is outstanding (then extends to link expiry).

### 6.5 Editing after placement
- **BR-F18-27** Editable statuses: `unconfirmed`, `unfulfilled`, `partially_fulfilled` (only unfulfilled quantities). Not editable: `draft` (use draft ops), `fulfilled`, `*returned`, `cancelled`, `expired`, on hold with `hold_reason = payment_review`.
- **BR-F18-28** Edit window: if `edit_window_minutes` set and `now > placed_at + window` ⇒ `EDIT_WINDOW_CLOSED` unless actor has `orders:edit_override`. If `allow_edit_after_payment = false` and `charge_status ≠ none` ⇒ `EDIT_NOT_ALLOWED_AFTER_PAYMENT`.
- **BR-F18-29** Line rules: quantity can't go below `quantity_fulfilled + quantity_in_pending_fulfillments`; removing a line = setting quantity to fulfilled qty and cancelling the rest (`quantity_cancelled` increases; line kept for history); added lines are new rows (`created_by` actor).
- **BR-F18-30** Re-pricing policy on commit (§8.7): existing lines keep their snapshot unit prices; new lines priced at current price (channel listing/price list, catalogue promotions); order-level discounts: percentage discounts are re-applied with the same percentage to the new discountable subtotal; fixed discounts keep amount but are capped by new subtotal; voucher minimum-spend no longer met ⇒ voucher **kept** but flagged (`discount_automatically_updated` only if staff chooses "Re-evaluate discounts"); automatic order promotions are **not** newly added unless "Re-evaluate discounts" is chosen (then F13 engine runs with `mode = edit`); shipping price recomputed only if delivery changed or `recompute_shipping = true`; taxes recomputed for all lines and shipping (address may have changed).
- **BR-F18-31** Address change: allowed until the first fulfillment of shippable lines is `shipped`; changing shipping country to one not covered by the current delivery method requires choosing a new delivery option (`DELIVERY_OPTION_REQUIRED`). Re-allocation triggered if fulfillable warehouse set changes.
- **BR-F18-32** Balance after commit: `Δ = new charge_basis − old charge_basis`. Positive ⇒ collect per `edit_additional_payment_mode` (payment link email / charge stored method / increase authorization via F16 / manual), order `payment_due_at = now + 72 h`. Negative ⇒ refund per `edit_refund_mode`: `auto_refund` creates & executes refund to original payment; `grant_only` creates `granted` refund for review. Zero ⇒ nothing.
- **BR-F18-33** Edits are stock-aware: added/increased quantities allocated immediately (F10 `allocate_lines`; shortage ⇒ preview problem `INSUFFICIENT_STOCK`, commit allowed only with `allow_oversell`); decreases deallocate.
- **BR-F18-34** Each commit increments `edit_count`, writes `edit_committed` event with diff, emits `order.updated` with `changes` incl. `lines` (F20/F22 contract), and F13 `commit_discounts(mode=edit)`. If an invoice exists: credit note/correction per `credit_note_on_refund` (auto ⇒ credit note for decreases; increases ⇒ additional invoice).

### 6.6 Cancellation
- **BR-F18-35** Full cancel allowed when no fulfillment is in `fulfilled|shipped|ready_for_pickup|delivered` (cancel those fulfillments first) — `ORDER_HAS_FULFILLMENTS`. Pending/awaiting fulfillments are cancelled automatically.
- **BR-F18-36** Partial cancel = cancel unfulfilled quantities of selected lines: the cancelled units' exact share is removed from the line and order totals (no re-pricing of other lines, no discount re-evaluation, §8.8); the resulting overpayment is refunded (auto/grant) or the excess authorization voided. Available any time while quantity remains unfulfilled.
- **BR-F18-37** Cancellation effects (same transaction unless noted): F10 deallocate (and release payment hold reservations); F13 `release(order)` (voucher redemption release if configured, gift card tender credit-back, store credit `reverse_debit`) — for partial cancel tenders are not reversed (they reduce charge basis instead); payments: uncaptured authorizations voided (F16 cancel request) for the cancelled amount; captured funds refunded via a `granted` refund with `reason_code = cancellation` executed automatically if `refund_on_cancel = auto` (input flag, default true for full cancel); digital links revoked (F07); purchased-but-unused gift cards deactivated (F13); emits `order.cancelled` (full) or `order.updated` + `order.lines_cancelled` (partial).
- **BR-F18-38** Shopper self-cancel (storefront): only within `customer_cancel_window_minutes` of `placed_at`, status `unconfirmed|unfulfilled`, no fulfillments, not on hold for fraud; full cancel only; `cancel_reason = customer_request`.

### 6.7 Fulfillment
- **BR-F18-39** Fulfillment requires: status `unfulfilled|partially_fulfilled` (or `unconfirmed` with `orders:fulfill` + explicit `confirm_order = true`), not on hold, and payment condition: `charge_status = full` OR (`authorize_status = full` and capture policy allows) OR `allow_unpaid_fulfillment` OR line is free (`total = 0`) — else `ORDER_NOT_PAID`.
- **BR-F18-40** One fulfillment = one warehouse (or none for non-stock lines). Lines in one fulfillment must be fulfillable from that warehouse; shippable and digital lines are never mixed (digital fulfillments `delivery_type = digital`, `warehouse_id = NULL`).
- **BR-F18-41** Quantity per fulfillment line ≤ line `quantity_to_fulfill`. Bundle parents are never fulfilled directly: fulfilling a bundle = fulfilling all its component lines in the proportional quantities (`BUNDLE_INCOMPLETE` otherwise, unless `allow_partial_bundle = true`).
- **BR-F18-42** Initial fulfillment status: `waiting_for_approval` if `fulfillment_requires_approval`; else `pending` if `use_pending_fulfillment_step`; else `fulfilled`. Stock deduction (F10 `deduct_for_fulfillment`) happens on entering `fulfilled`.
- **BR-F18-43** Preorder lines (`is_preorder` and variant still in preorder) cannot be fulfilled (`PREORDER_NOT_RELEASED`).
- **BR-F18-44** Digital lines: fulfillment `fulfilled` ⇒ F07 `digital_download_link.issue(order_line)`; automatic when order paid and `auto_fulfill_digital` and F07 `automatic_fulfillment` (BR-F07).
- **BR-F18-45** Gift card lines: fulfillment of gift card lines triggers F13 issuance when `discount_settings.gift_card_issue_on = fulfillment` (physical cards activated); non-shippable cards auto-fulfilled when `auto_fulfill_gift_cards` and paid.
- **BR-F18-46** Click & collect: fulfillment `delivery_type = collection_point` from the pickup warehouse (or transfer arrived); flow `fulfilled → ready_for_pickup` (generates 6-digit `pickup_code`, notifies customer) `→ delivered` (staff confirms pickup by code or override); unclaimed after warehouse `pickup_hold_days` ⇒ staff task (home widget) to cancel/refund.
- **BR-F18-47** Fulfillment cancel allowed in `waiting_for_approval|pending|fulfilled|ready_for_pickup`; for `shipped` only with `force = true` (lost parcel / intercepted) — requires restock decision; `delivered` cannot be cancelled (use return). Cancel restores line quantities to unfulfilled (BR F10-41).
- **BR-F18-48** `capture_on_fulfillment`: on entering `fulfilled`, F16 charge requested for `min(fulfilled value incl. proportional shipping on first fulfillment, authorized remaining)`.
- **BR-F18-49** `order.fulfilled` emitted when status becomes `fulfilled`; `order.fulfillment.created` on creation (any initial status); `order.fulfillment.shipped/delivered` on those transitions.

### 6.8 Returns
- **BR-F18-50** Return eligibility (storefront): channel `allow_customer_returns`; order not cancelled; line fulfilled & delivered (or fulfilled if anchor = fulfilled); `now ≤ anchor + return_window_days` per fulfillment; line not excluded by `non_returnable_rules` (gift cards & digital always excluded by default); requested qty ≤ `quantity_fulfilled − quantity_returned − quantity in open returns`. Staff can override window/rules with `returns:override_policy`.
- **BR-F18-51** Requested resolution must be in `allowed_return_resolutions`; `exchange` requires the exchange variant to belong to the same product (v1) and be available (F10) in the channel; price difference handling §8.13.
- **BR-F18-52** Reasons with `requires_comment`/`requires_photo` enforce input (`RETURN_REASON_DETAILS_REQUIRED`).
- **BR-F18-53** Approval: `return_requires_approval = false` ⇒ auto-approve all requested quantities. Approval may reduce quantities per line (`quantity_approved`) and set return method & warehouse; rejection requires `rejection_reason`.
- **BR-F18-54** Return labels: `return_label_mode = auto` ⇒ F17 purchases a return label/paperless code on approval with configured carrier; `manual` ⇒ staff action; `none` ⇒ customer ships on own.
- **BR-F18-55** Receiving (`return.receive`): per line `quantity_received`, `condition`, `restock_decision`, `restock_warehouse_id`; partial receipts allowed (status stays `in_transit`/`approved` → `received` when all approved qty received or staff closes with "Mark rest as not received"). Restock executes F10 `restock(return_restock)` per line immediately on receipt. `order_line.quantity_returned` and fulfillment line `quantity_returned` updated on receipt.
- **BR-F18-56** Completion: resolutions executed — refund lines (granted refund, method original_payment, amounts §8.12 minus fees), store credit lines (F13 credit, + bonus), exchange lines (exchange order §8.13). `return_method = keep_item` allows completion without receipt (`quantity_received` = approved, no restock).
- **BR-F18-57** Fees: restocking fee = `restocking_fee_percent × value of lines with customer-fault reasons`; return shipping fee deducted when `return_shipping_paid_by` resolves to customer and merchant issued the label. Fees never exceed the refund amount; staff can waive per return.
- **BR-F18-58** Order status after returns: `partially_returned` / `returned` per §8.4.

### 6.9 Refunds
- **BR-F18-59** Max refundable: `Σ refunds (non-failed, non-cancelled) ≤ total_gross` (tenders included as refundable to their instruments). Per method caps: `original_payment` ≤ Σ refundable of transactions (charged − refunded − pending); `gift_card` ≤ gift card tender amount not yet refunded (or unlimited when issuing new card); `store_credit` ≤ remaining refundable total; `manual` ≤ remaining refundable total. Error `AMOUNT_GREATER_THAN_AVAILABLE {available}`.
- **BR-F18-60** Line refund amount default = cumulative proportional share of `total_price_gross` (§8.12.1); quantity refund ≤ `quantity_fulfilled − quantity_refunded` (unfulfilled units are cancelled, not refunded — `REFUND_UNFULFILLED_USE_CANCEL`); for fulfilled-and-not-returned units a warning "Items not returned" is shown, not an error. Partial amount without quantity (`quantity = 0`) allowed for price adjustments (≤ line remaining refundable amount).
- **BR-F18-61** Shipping refund ≤ `shipping_gross − Σ previous shipping refunds` (`SHIPPING_COSTS_ALREADY_GRANTED` when 0 remain).
- **BR-F18-62** Refund execution for `original_payment`: allocate amount over transactions (§8.12.3), request F16 refund per transaction; status `pending` until all allocations resolved; `succeeded` when all succeeded; `failed` if any failed (failed parts can be retried or re-routed to another method by staff).
- **BR-F18-63** Refunds of unpaid/authorized-only orders are not refunds: they're cancellations (void) — `NOTHING_TO_REFUND` when charged = 0 and method original_payment.
- **BR-F18-64** `order.refunded` emitted on each refund reaching `succeeded` with `data.is_full`; `refund_status` `full` when Σ succeeded = total_gross.
- **BR-F18-65** Digital links revoked and purchased gift cards deactivated when the respective line is fully refunded (F07/F13 contracts).
- **BR-F18-66** Refund to store credit requires a customer account (`STORE_CREDIT_REQUIRES_CUSTOMER`); refund to gift card issues a new gift card (F13 `issue_for_refund`) or re-credits the original tender card (`gift_card.credit`) when the order was paid by gift card.

### 6.10 Invoices
- **BR-F18-67** Invoice numbers allocated only at issuance (status → `issued`) from F05 `invoice` / `credit_note` / `proforma` formats (internal provider) or taken from the provider response (app/integration); uniqueness per `(kind, number)`.
- **BR-F18-68** At most one active (`issued`) invoice of kind `invoice` per order unless an edit increased the total (then additional invoice for the difference) — `INVOICE_ALREADY_EXISTS`. Voiding an invoice requires a reason; voided invoices keep their number.
- **BR-F18-69** Credit note created for each succeeded refund when an issued invoice exists and `credit_note_on_refund = auto`; credit note lines mirror refund lines & shipping with negative amounts; `corrects_invoice_id` = latest issued invoice.
- **BR-F18-70** Invoice content snapshot uses seller data from F05 `store_settings` (legal entity, address, VAT/tax ids) at issue time and buyer data from billing address (+ `vat_id`).
- **BR-F18-71** Gapless numbering: invoice/credit-note sequences are incremented inside the issuance transaction; failed generation after number allocation keeps the invoice `issued` with `asset_id = NULL` and a retry job for the PDF (number never reused).

### 6.11 Unpaid orders
- **BR-F18-72** Checkout-origin orders with `charge_status = none` and `authorize_status = none` (e.g., bank transfer, pay-by-link, BLIK pending) get `payment_due_at = placed_at + unpaid_order_expiry_minutes` (if configured). COD orders (F16 method flagged `is_deferred = true`) are exempt from expiry (`payment_due_at = NULL`).
- **BR-F18-73** Reminders at `payment_due_at − offset` for each offset in `unpaid_reminder_offsets_minutes` (F19 template `order_payment_reminder` with payment link). Expiry at `payment_due_at`: status → `expired`, stock released, discounts/tenders released, `order.expired` emitted, customer notified (template `order_expired`).
- **BR-F18-74** A payment arriving after expiry (late bank transfer) ⇒ order stays expired, `overcharged` charge status, staff alert `order.paid_after_expiry` (staff may reactivate via `order.reactivate` if stock available, or refund).

### 6.12 Notes & events
- **BR-F18-75** Notes: ≤ 5 000 chars, markdown-lite (bold, italic, links, lists); mentions `@user` notify staff (F25); `is_customer_visible` notes appear in storefront timeline and trigger optional email (`notify_customer`).
- **BR-F18-76** Every state-changing operation writes ≥ 1 `order_event` in the same transaction.
- **BR-F18-77** (03 R-05) `allow_unpaid_orders = false` ⇒ F15 completion requires full authorization or charge (`completion_payment_requirement` per F15 settings, never `none`); `true` ⇒ completion may proceed unpaid and the order starts with `charge_status = none`, subject to `unpaid_order_expiry_minutes` and reminders. Turning it off does not affect existing unpaid orders.

---

## 7. State machines

### 7.1 Order status

```mermaid
stateDiagram-v2
    [*] --> draft : draft_order.create
    [*] --> unconfirmed : placed (manual confirm / hold / awaiting payment for auto-confirm)
    [*] --> unfulfilled : placed (auto-confirmed)
    draft --> unconfirmed : draft_order.complete (on hold)
    draft --> unfulfilled : draft_order.complete
    draft --> [*] : draft deleted / expired
    unconfirmed --> unfulfilled : confirm (manual / auto on payment)
    unconfirmed --> cancelled : cancel
    unconfirmed --> expired : payment due passed
    unfulfilled --> partially_fulfilled : fulfillment (some qty)
    unfulfilled --> fulfilled : fulfillment (all qty)
    unfulfilled --> cancelled : cancel
    unfulfilled --> expired : payment due passed (unpaid, nothing fulfilled)
    partially_fulfilled --> fulfilled : remaining qty fulfilled or cancelled
    partially_fulfilled --> unfulfilled : fulfillment cancelled
    fulfilled --> partially_fulfilled : fulfillment cancelled / qty added by edit
    fulfilled --> partially_returned : return received (some)
    partially_fulfilled --> partially_returned : return received
    partially_returned --> returned : all fulfilled qty returned
    returned --> [*]
    cancelled --> [*]
    expired --> unfulfilled : reactivate (late payment, stock available)
```

| Transition | Trigger / op | Guard | Side effects | Events |
|---|---|---|---|---|
| → unconfirmed / unfulfilled | `checkout.complete` (F15), `order.create` (api), `draft_order.complete`, `order.import` | BR-F18-15/16/24 | allocation, discounts commit, number, token | `order.created` (+ `order.confirmed` when unfulfilled) |
| unconfirmed → unfulfilled | `order.confirm` or auto when payment condition met | not on hold | `confirmed_at` | `order.confirmed` |
| * → partially_fulfilled / fulfilled | fulfillment reaches `fulfilled`+ | | | `order.fulfilled` (when fulfilled) |
| * → partially_returned / returned | return receipt | | | `order.updated` (status change) |
| unconfirmed/unfulfilled → cancelled | `order.cancel` | BR-F18-35 | BR-F18-37 | `order.cancelled` |
| unconfirmed/unfulfilled → expired | expiry job | unpaid, no fulfillments | release stock/discounts | `order.expired` |
| expired → unfulfilled | `order.reactivate` | paid (charge full) & stock allocatable | re-allocate, re-commit discounts if still valid (else manual discount equivalents) | `order.reactivated`, `order.updated` |

Status is computed (BR-F18-11); the diagram lists reachable transitions.

### 7.2 Fulfillment status

```mermaid
stateDiagram-v2
    [*] --> waiting_for_approval : created (approval required)
    [*] --> pending : created (pending step / WMS)
    [*] --> fulfilled : created (direct)
    waiting_for_approval --> pending : approve (pending step on)
    waiting_for_approval --> fulfilled : approve
    pending --> fulfilled : confirm packed (WMS/staff) — stock deducted
    fulfilled --> shipped : tracking in transit / mark shipped / label (setting)
    fulfilled --> ready_for_pickup : C&C ready
    fulfilled --> delivered : hand-over without carrier (local/own fleet) / digital
    shipped --> delivered : carrier delivered / mark delivered
    ready_for_pickup --> delivered : picked up
    waiting_for_approval --> cancelled : cancel
    pending --> cancelled : cancel
    fulfilled --> cancelled : cancel (restock?)
    ready_for_pickup --> cancelled : cancel (restock)
    shipped --> cancelled : cancel with force (lost / intercepted)
    delivered --> [*]
    cancelled --> [*]
```

Digital fulfillments go `fulfilled → delivered` immediately (links issued). Events: `order.fulfillment.created`, `order.fulfillment.approved`, `order.fulfillment.fulfilled` (stock deducted), `order.fulfillment.shipped`, `order.fulfillment.ready_for_pickup`, `order.fulfillment.delivered`, `order.fulfillment.cancelled`, `order.fulfillment.tracking_updated`.

### 7.3 Return status

```mermaid
stateDiagram-v2
    [*] --> requested : customer/staff request
    [*] --> approved : staff-created / auto-approve
    requested --> approved : approve (qty may be reduced)
    requested --> rejected : reject (reason)
    requested --> cancelled : customer/staff cancel
    approved --> in_transit : return label in transit / customer marks shipped
    approved --> received : items received (in store / quick receive)
    approved --> completed : keep_item resolution executed
    approved --> cancelled : cancel (deadline passed / staff)
    in_transit --> received : all approved qty received (or rest marked not received)
    received --> completed : resolutions executed (refund / store credit / exchange)
    rejected --> [*]
    cancelled --> [*]
    completed --> [*]
```

Events: `order.return.requested`, `order.return.approved`, `order.return.rejected`, `order.return.in_transit`, `order.return.received`, `order.return.completed`, `order.return.cancelled`, `order.return.deadline_approaching`. Deadline job: approved returns with no movement after `return_deadline_at` → `cancelled` (reason `deadline_passed`; customer notified 3 days before).

### 7.4 Refund status

```mermaid
stateDiagram-v2
    [*] --> granted : order_refund.create
    granted --> pending : request execution (PSP / store credit / gift card / manual record)
    granted --> cancelled : cancel (before execution)
    pending --> succeeded : all allocations succeeded
    pending --> failed : any allocation failed
    failed --> pending : retry failed parts / switch method
    failed --> cancelled : abandon
    succeeded --> [*]
    cancelled --> [*]
```

Store credit, gift card and manual methods go `granted → pending → succeeded` synchronously in one transaction (no external call) — `pending` is transient.

### 7.5 Invoice status

```mermaid
stateDiagram-v2
    [*] --> requested : request (manual / auto rule)
    requested --> issued : internal render / provider success (number assigned)
    requested --> failed : provider error
    failed --> requested : retry
    issued --> issued : resend / regenerate PDF (same number)
    issued --> voided : void (reason)
    voided --> [*]
```

### 7.6 Order edit session

```mermaid
stateDiagram-v2
    [*] --> open : order.edit_begin
    open --> open : stage operation / preview
    open --> committed : commit (version matches)
    open --> discarded : discard
    open --> expired : 2 h inactivity
    committed --> [*]
    discarded --> [*]
    expired --> [*]
```

### 7.7 Payment-related orthogonal statuses (derived)

| Status | Values | Computed from (§8.3) |
|---|---|---|
| `charge_status` | none → partial → full → overcharged (and back on edits/refunds) | charged vs charge basis |
| `authorize_status` | none → partial → full | authorized + charged vs charge basis |
| `refund_status` | none → partial → full | Σ succeeded refunds vs total_gross |
| `shipment_status` | not_applicable / none → partially_shipped → shipped → partially_delivered → delivered | fulfillments |

---

## 8. Algorithms & computations

### 8.1 Order creation from checkout (snapshot contract with F15)

Called by F15 `checkout.complete` inside its transaction after final price recalculation, F17 `validate_selection`, F10 `check_lines`, payment condition checks.

```
function create_order_from_checkout(chk, result /* F15 final pricing result */, tx):
    s = channel_order_settings[chk.channel_id]
    existing = SELECT sales_order WHERE checkout_id = chk.id AND origin = 'checkout' FOR UPDATE
    if existing: return existing                                  -- idempotent (BR-F18-01)
    cust = F14.customer.resolve_for_order(chk.email, chk.customer_id, chk.channel_id, chk.billing_address)
    o = new sales_order {
        origin: 'checkout', status: TBD, channel_id, checkout_id: chk.id, customer_id: cust,
        customer_email: chk.email, customer_phone: chk.billing_address.phone ?? chk.shipping_address?.phone,
        customer_locale: chk.language, customer_note: chk.customer_note, gift_message: chk.gift_message,
        purchase_order_number: chk.purchase_order_number, customer_group_ids: groups(cust),
        billing_address: chk.billing_address, shipping_address: chk.shipping_address,
        requires_shipping: result.requires_shipping, currency: chk.currency,
        prices_entered_with_tax, display_gross_prices, tax_exempt, tax_calculation_strategy, tax_app_id: from result.tax_context,
        money columns: copied from result totals (subtotals, discounts, shipping, taxes, totals),
        gift_card_tender_amount: Σ result.tenders.gift_cards, store_credit_tender_amount: result.tenders.store_credit,
        delivery_type, shipping_method_id, shipping_method_name, collection_point_warehouse_id,
        delivery_snapshot: chk.delivery.snapshot, promised_delivery_min_on/max_on: snapshot.estimate,
        total_weight_grams: result.weight, is_test: env.type != production or any txn.mode == test,
        client_ip, client_user_agent: chk.client_*, public_token: random_base62(22),
        metadata: chk.metadata (public keys), private_metadata: chk.private_metadata }
    o.number = allocate_number('order', o)                         -- §8.17
    o.placed_at = now()
    for cl in chk.lines (parents before children):
        snap = F07.product.snapshot_for_order_line(cl.variant_id, chk.channel_id, chk.language)
        insert order_line { checkout_line_id: cl.id, variant_id, product_id, product_type_kind: snap.kind,
            product_name, variant_name, translated_*: snap (locale), sku, gtin, attributes, category_name, brand_name,
            thumbnail_asset_id, is_shipping_required, is_gift_card, is_gift: cl.is_gift, is_preorder, preorder_ships_on,
            bundle_parent_line_id: map(cl.bundle_parent_line_id), weight_grams, quantity: cl.quantity,
            prices: copied from result.lines[cl.id] (undiscounted unit/total net/gross, base_unit_price, unit discount,
                    unit price net/gross, line subtotal, order_discount_allocated, total net/gross, tax rate/amount/class/country),
            unit_cost_amount: listing.cost_amount, is_price_overridden: cl.is_price_overridden, price_override_reason,
            metadata: cl.metadata }
    for d in result.applied_discounts: insert order_discount (line ids mapped)
    line_map = {checkout_line_id → order_line_id}
    F13.commit_discounts(chk, o, result, tenders)                  -- may raise DISCOUNT_NO_LONGER_AVAILABLE → rollback
    F16.payment_transaction.reassign_to_order(chk.id, o.id)        -- transactions keep checkout_id and get order_id
    if allocate_on(channel) == 'order_created': F10.allocate_order(o, line_map)
    else: F10.hold_for_payment(o, chk.id, until = payment_due_at or now + 7 d)
    recompute_payment(o)                                           -- §8.3
    o.status = initial_status(o, s)                                -- BR-F18-16
    if o.status == 'unfulfilled': o.confirmed_at = now()
    if checkout unpaid & s.unpaid_order_expiry_minutes and not deferred payment: o.payment_due_at = now + expiry
    insert order_event('placed' | 'placed_automatically_from_paid_checkout')
    outbox: order.created; if confirmed: order.confirmed; if charge full: order.paid
    after commit (async): risk assessment (§8.15), auto-fulfill digital/gift cards if paid (§8.10), invoice rule (§8.16), notifications (F19 via events)
```

### 8.2 Line price fields (derivation reference)

For each line with quantity `q` in entered basis `B` (gross if `prices_entered_with_tax`):

```
undiscounted_unit_B        = step-1 price                                  (01 §6.3)
unit_price_B               = round(undiscounted_unit_B − Σ line-level discounts per unit)   (§6.1 a)
line_subtotal_B            = round(unit_price_B × q)                         (§6.1 b)
order_discount_allocated   = Σ allocations of order-scope discounts to this line   (§6.1 d)
line_total_B               = line_subtotal_B − order_discount_allocated
tax (gross mode)           = round(line_total_B × rate / (100 + rate)); total_gross = line_total_B; total_net = total_gross − tax
tax (net mode)             = round(line_total_B × rate / 100);          total_net = line_total_B;  total_gross = total_net + tax
unit_price_net/gross       = derived from unit_price_B with the same tax rule per unit (display)
```
(Tax app results, when used, replace the tax rule but must keep `total_gross = total_net + tax_amount` per line.)

### 8.3 Payment aggregation

```
function recompute_payment(o):
    T = payment_transactions where order_id = o.id (exclude test transactions in production? no — is_test flags order)
    o.total_authorized_amount = Σ t.authorized_amount
    o.total_charged_amount    = Σ t.charged_amount                       -- net of refunds (F16 semantics)
    R_ok      = refunds with status succeeded
    o.total_refunded_amount        = Σ R_ok.amount
    o.total_refund_pending_amount  = Σ refunds status pending .amount
    o.total_granted_refund_amount  = Σ refunds status in (granted, pending, succeeded) .amount
    tenders = o.gift_card_tender_amount + o.store_credit_tender_amount + o.exchange_credit_tender_amount
    refunded_to_original = Σ allocations.amount (status succeeded) of R_ok where method = original_payment and not is_settlement
                           -- settlement refunds return value already removed from total_gross; subtracting it again would double count
    o.charge_basis_amount = o.status in ('cancelled','expired') ? 0
                          : max(0, o.total_gross_amount − tenders − refunded_to_original)
    o.amount_due = o.charge_basis_amount − o.total_charged_amount
    c = o.total_charged_amount; b = o.charge_basis_amount
    o.charge_status = c > b ? 'overcharged' : (b == 0 or c == b) ? (c == 0 and b > 0 ? 'none' : 'full')
                      : c == 0 ? 'none' : 'partial'
    a = o.total_authorized_amount + c
    o.authorize_status = b == 0 ? 'full' : a >= b ? 'full' : a > 0 ? 'partial' : 'none'
    settled = Σ R_ok.amount where is_settlement
    o.refund_status = o.total_refunded_amount == 0 ? 'none'
                    : o.total_refunded_amount >= o.total_gross_amount + settled ? 'full' : 'partial'
    if o.charge_status == 'full' and o.paid_at is null and o.status not in ('cancelled','expired'):
        o.paid_at = now(); emit order.paid (once, BR-F18-13)      -- basis 0 of a closed order is no payment
    if transitions crossed: write order_event (fully_paid / overcharged), F10 allocate on payment, auto-confirm, auto-fulfill
```

Edge: orders totally covered by tenders (`b = 0`, `c = 0`) are `full` at placement.

### 8.4 Status recomputation

```
function recompute_status(o):
    if o.status in ('draft','cancelled','expired'): return                      -- only explicit ops leave these
    if o.confirmed_at is null: base = 'unconfirmed' else base = null
    L = lines where not bundle parent (bundle parents mirror children)
    q   = Σ (l.quantity − l.quantity_cancelled)
    if q == 0: o.status = 'cancelled'; set cancelled_at if null; emit order.cancelled (reason edit_removed_all); return
    f   = Σ l.quantity_fulfilled
    r   = Σ l.quantity_returned
    if base: o.status = base; return             -- unconfirmed stays even if partially fulfilled by import
    if r > 0:
        o.status = (r == f and f == q) ? 'returned' : 'partially_returned'
    elif f == 0: o.status = 'unfulfilled'
    elif f < q:  o.status = 'partially_fulfilled'
    else:        o.status = 'fulfilled'; o.fulfilled_at ??= now()
    -- shipment status
    S = fulfillments not cancelled with delivery_type in (shipping, pickup_point, local_delivery, collection_point)
    if not o.requires_shipping: o.shipment_status = 'not_applicable'
    else:
        shipped_units   = Σ lines of S with status in (shipped, ready_for_pickup, delivered)
        delivered_units = Σ lines of S with status = delivered
        shippable_q     = Σ (quantity − cancelled) of shippable lines
        o.shipment_status = delivered_units == shippable_q ? 'delivered'
                          : delivered_units > 0 ? 'partially_delivered'
                          : shipped_units == shippable_q ? 'shipped'
                          : shipped_units > 0 ? 'partially_shipped' : 'none'
        if o.shipment_status == 'delivered': o.delivered_at ??= now()
    if status changed: order_event status_changed; emit order.updated (changes.status); emit order.fulfilled when → fulfilled
```

Bundle parent line quantities: `quantity_fulfilled(parent) = min over children floor(child.fulfilled / child.per_bundle_qty)`; same for returned/refunded/cancelled (display only).

**Bundle money contract (resolved in spec review; see F15 §8 "Step 5b" and 03-cross-module-contracts C-01):** F13 prices and discounts the bundle **parent** as one unit. Before tax, F15 allocates the parent's post-discount total (and its undiscounted total) to the **component children** by `allocation_weight` (01 §6.1 rounding). The order snapshot therefore stores **real allocated amounts and taxes on the children**. The parent line's money fields are the sums of its children and are display-only. Consequences:
- Taxes, invoices and the OSS/VAT reports use children (tax classes may differ per component).
- Refunds, returns and cancellations operate on **children** amounts. For bundles with `bundle_definition.return_policy = whole_bundle_only` (F11 BR-F11-24), a return must include all components in bundle proportions, else `BUNDLE_RETURN_INCOMPLETE`.
- Discounts from a bundle *offer* (F13 `type = bundle`, e.g. suit + tie −5 %) are AppliedDiscounts allocated to the participating lines. Returning one item refunds only that line's discounted amount; v1 does **not** claw back the discount on the kept item (90-gaps D).
- Stock operations (allocation, deduction, restock) always use children.

### 8.5 Confirmation & auto-confirmation

```
on order created / payment recomputed / hold released:
    s = settings
    if o.status != 'unconfirmed' or o.is_on_hold: return
    if s.auto_confirm_orders and (not s.auto_confirm_requires_payment or o.authorize_status == 'full' or o.charge_status == 'full'):
        o.confirmed_at = now(); recompute_status; event confirmed {mode: auto}; emit order.confirmed
```

### 8.6 Draft orders

```
draft_order.create(input):  status = draft, origin = draft, draft_number = allocate_number('draft_order'), public_token,
                            draft_expires_at = now + s.draft_order_expiry_days, currency = channel currency, lines/addresses from input
draft recalculation (on every draft mutation):
    ctx = { channel, customer (+groups), lines [{variant, qty, price_override?, frozen_price? (if now < price_frozen_at + freeze)}],
            vouchers, manual_discounts, addresses, delivery option (F17 list for purpose=draft_order), mode: 'draft' }
    result = F15.pricing_engine.calculate(ctx)            -- same pipeline 01 §6.3 incl. F13 engine (manual discounts last), F12 taxes
    if tax app fails: o.tax_error = message; totals marked "tax pending"; completion blocked (fail-closed)
    persist line price fields, order_discount rows (replace all), totals; event draft_updated {changes}
draft_order.complete(id, allow_oversell = false, notify_customer = true):
    validate BR-F18-23; lock order
    final recalculation (prices of non-frozen lines refreshed)
    stock: F10.check_lines → problems; if problems and not allow_oversell: error INSUFFICIENT_STOCK {lines}
    o.number = allocate_number('order'); o.placed_at = now(); o.origin = 'draft'
    F13.commit_discounts(draft as checkout-like source, is_draft_order = true)
    F10.allocate_order(o, allow_oversell)
    o.confirmed_at = now() unless held; recompute_status, recompute_payment
    events: placed_from_draft; emit draft_order.completed, order.created, order.confirmed
```

### 8.7 Order edit (staged)

```
edit_begin(order): check BR-F18-27/28; create order_edit(open, base_order_version = order.version)
edit_stage(edit, ops[]): validate each op syntactically & against current order; append; preview = edit_preview(edit)
edit_preview(edit):
    virtual = apply ops to an in-memory copy of order lines/addresses/delivery
    -- pricing
    for existing lines unchanged in price: keep unit_price snapshot (BR-F18-30)
    for new lines: price via F15 engine at current prices (customer groups, price lists, catalogue promotions)
    for override_price ops: unit price = override (reason recorded)
    order discounts: if edit.reevaluate_discounts: F13.engine(mode=edit) else rescale_existing(order discounts, new discountable subtotal)
    shipping: if delivery changed or recompute_shipping: F17.quote(new option, purpose=order_edit) else keep
    taxes: F12 (or order.calculate_taxes sync webhook) on all lines + shipping
    stock: F10.check_lines for added/increased quantities (excluding the order's own allocations)
    new_basis = charge basis with new total (§8.3 formula)
    balance = new_basis − order.charge_basis_amount
    return { lines_diff, totals_before, totals_after, discounts_before/after, taxes, stock_problems, balance,
             suggested_balance_action: balance > 0 ? {type: collect, mode: s.edit_additional_payment_mode}
                                     : balance < 0 ? {type: refund, mode: s.edit_refund_mode, amount: −balance} : none }
edit_commit(edit, balance_action?, allow_oversell = false):
    lock order; require order.version == edit.base_order_version else CONFLICT (preview must be redone)
    p = edit_preview(edit); if p.stock_problems and not allow_oversell: error INSUFFICIENT_STOCK
    apply: new lines inserted; quantities: increases → quantity += Δ; decreases → quantity_cancelled += Δ (never reduce `quantity`)
           — note: for removed lines, quantity_cancelled = quantity − fulfilled − pending
    replace line price fields & discounts & shipping & addresses & totals from p
    F10: allocate_lines for increases/new; deallocate for decreases; reallocate if address changed warehouse set
    F13.commit_discounts(order, mode=edit)
    recompute_payment; recompute_status
    balance handling:
        collect: payment_link → F16.create_order_payment_link(order, amount, expires=72h) + F19 email; payment_due_at = +72 h
                 charge_stored_method → F16.charge_stored_method(order, amount) (async; failure ⇒ fallback to payment link)
                 increase_authorization → F16 transaction.request_authorization_increase (if supported) else payment link
                 manual → nothing (amount_due shown)
        refund: auto_refund → order_refund.create(method original_payment, amount, reason_code order_edit, edit_id) + execute
                grant_only → order_refund.create(status granted)
    invoices: if issued invoice exists → credit note (decrease) or additional invoice (increase) per settings
    edit.status = committed; order.edit_count++; order.last_edited_at = now()
    events: edit_committed {ops summary, totals before/after, balance}; emit order.updated {changes: {lines: [...], total_gross_amount: [old,new], ...}}
    if edit.notify_customer: F19 template order_updated
```

`rescale_existing`: percentage order discounts → recompute `amount = round(pct × new discountable subtotal)`; fixed → `min(amount, new discountable subtotal)`; re-allocate (01 §6.1) across current lines.

### 8.8 Cancellation

```
order.cancel(o, reason, note?, refund = 'auto'|'grant'|'none', restock_pending_fulfillments = true, notify_customer = true):
    require BR-F18-35; lock o
    for f in fulfillments with status in (waiting_for_approval, pending): fulfillment_cancel(f, restock=false)   -- not deducted yet
    for l in lines: l.quantity_cancelled = l.quantity − l.quantity_fulfilled   (= all, since none fulfilled)
    F10.deallocate(all lines); F10.release_checkout(o.checkout_id) if holds exist
    F13.release(o, reason='order_cancelled')         -- vouchers (per settings), gift card tenders credited back, store credit reversed
    o.gift_card_tender_amount = 0; o.store_credit_tender_amount = 0   (tender reversal recorded as gift_card/store_credit events by F13)
    payments: for t in transactions:
        if t.authorized_amount > 0: F16.request_cancel(t)                  -- void authorization
        if t.charged_amount > 0 and refund != 'none':
            r = order_refund.create(method original_payment, amount = t.charged_amount, reason_code cancellation, lines: all with full amounts)
            if refund == 'auto': execute(r)
    F07.revoke links; F13 deactivate purchased unused gift cards of the order
    o.status = cancelled; cancelled_at; cancel_reason/note
    event cancelled; emit order.cancelled
partial_cancel(o, lines[{order_line_id, quantity}], refund = 'auto'|'grant'|'none', notify):
    for each: require quantity ≤ quantity_to_fulfill; F10.deallocate(line, quantity)
    -- "edit without re-pricing": remove the cancelled units' share, other lines untouched
    n_eff = l.quantity − l.quantity_cancelled; T = l.total_price_gross_amount
    removed_gross = (quantity == n_eff) ? T : round_half_up(T × quantity / n_eff)
    removed_tax   = (quantity == n_eff) ? l.tax_amount : round_half_up(l.tax_amount × quantity / n_eff)
    removed_alloc = (quantity == n_eff) ? l.order_discount_allocated_amount : round_half_up(l.order_discount_allocated_amount × quantity / n_eff)
    l.quantity_cancelled += quantity
    l.total_price_gross −= removed_gross; l.tax_amount −= removed_tax; l.total_price_net = l.total_price_gross − l.tax_amount
    l.line_subtotal_* and undiscounted_total_* scaled the same way; l.order_discount_allocated_amount −= removed_alloc
    order-scope order_discount rows: amount −= removed_alloc share per discount (allocations updated); totals recomputed (BR-F18-03)
    recompute_payment (charge basis drops) ; if amount_due < 0 (already charged):
        refund == 'auto'  → order_refund.create(original_payment, amount = −amount_due capped by refundable, reason_code cancellation,
                            lines: [{order_line_id, quantity, amount: removed_gross, is_cancellation: true}]) + execute
        refund == 'grant' → same, status granted
    elif authorized beyond basis: F16.request_cancel(t, amount = authorized − basis) when partial void supported
    recompute_status
    event cancelled {lines, removed amounts}; emit order.updated (changes.lines, totals) + order.lines_cancelled
```

Design note: a **partial** cancellation removes exactly the cancelled units' share (no re-pricing of other lines, discounts are not re-evaluated) and settles the difference by refund/void. A **full** cancellation keeps the original totals as the record of what was ordered; the charge basis of a cancelled/expired order is 0 (§8.3), so everything charged becomes refundable. Edits (§8.7), in contrast, re-price. The dashboard offers "Cancel items" (no re-pricing) and "Edit order" (re-pricing) explicitly.

### 8.9 Fulfillment

```
order.fulfill(o, input{ warehouse_id?, lines[{order_line_id, quantity}], tracking_number?, tracking_url?, carrier?,
                        notify_customer = true, allow_stock_to_be_exceeded = false, approve_now?, mark_as_shipped = false,
                        buy_label?: {…F17 input}, external_reference? }):
    require BR-F18-39..43; lock o and lines
    group lines: stock lines (tracked or untracked physical) vs digital/gift-card/service lines
    if stock lines: wh = input.warehouse_id ?? suggest_warehouse(o, lines)   -- warehouse holding most allocations for these lines
    f = insert order_fulfillment(number = render(fulfillment, order.number, o.next_fulfillment_seq++), warehouse_id, delivery_type,
                                 status = initial (BR-F18-42), tracking…, notify_customer, stock_exceeded flag, source)
    insert order_fulfillment_line rows
    if f.status in (waiting_for_approval, pending): line.quantity_in_pending_fulfillments += qty
    else: enter_fulfilled(f, allow_stock_to_be_exceeded)
    event fulfillment_created (+ awaits_approval); emit order.fulfillment.created
    if input.buy_label: F17.purchase_label(f, input.buy_label)        -- after commit; failure doesn't roll back the fulfillment
    if mark_as_shipped or tracking given & setting: mark_shipped(f)

enter_fulfilled(f, allow_exceed):
    F10.deduct_for_fulfillment(f, allow_exceed)                        -- may raise INSUFFICIENT_STOCK → abort
    for fl: line.quantity_fulfilled += fl.quantity; line.quantity_in_pending_fulfillments −= (if was pending)
    f.status = 'fulfilled'; f.fulfilled_at = now()
    digital lines: F07.digital_download_link.issue(line) ; f → delivered immediately for digital-only fulfillments
    gift card lines: F13 issuance if issue_on = fulfillment
    if s.capture_on_fulfillment: F16.request_charge(order, amount_for(f))
    recompute_status(o)
    events fulfillment_fulfilled; emit order.fulfillment.fulfilled (+ order.fulfilled when status reached)

approve(f): require waiting_for_approval, order not on hold; f.status = use_pending ? 'pending' : enter_fulfilled
confirm_packed(f, tracking?, parcels?): require pending → enter_fulfilled (WMS/API)
mark_shipped(f, source): require fulfilled; f.status = shipped; shipped_at; emit order.fulfillment.shipped; F19 notification if notify
mark_ready_for_pickup(f): require fulfilled & delivery_type collection_point; pickup_code = random 6 digits; emit order.fulfillment.ready_for_pickup
mark_delivered(f, at, source): require shipped|ready_for_pickup|fulfilled; f.status = delivered; delivered_at; recompute_status (shipment); emit order.fulfillment.delivered
    (pickup: verify input pickup_code == f.pickup_code unless override permission)
cancel_fulfillment(f, restock: bool, restock_warehouse_id?, reason):
    require BR-F18-47
    if f.status in (fulfilled, shipped, ready_for_pickup):
        F10.restock(fulfillment_cancel, warehouse = restock_warehouse_id ?? f.warehouse_id) if restock
        line.quantity_fulfilled −= fl.quantity
        F10.allocate_lines(lines, preferred_warehouse = restock_warehouse_id)  -- re-allocate (BR F10-41)
    else: line.quantity_in_pending_fulfillments −= fl.quantity
    revoke digital links of those lines (if digital fulfillment cancelled)
    f.status = cancelled; recompute_status; emit order.fulfillment.cancelled
```

`suggest_warehouse`: warehouse with the largest Σ allocated quantity for selected lines; ties → channel sort.

### 8.10 Automatic fulfillments

```
on order.paid (or created when total 0):
    if o.is_on_hold: defer until released
    D = lines with kind digital & F07 automatic_fulfillment & quantity_to_fulfill > 0   if s.auto_fulfill_digital
    G = lines with kind gift_card & not shippable                                       if s.auto_fulfill_gift_cards
    V = lines with kind service                                                         if s.auto_fulfill_services
    if D ∪ G ∪ V non-empty: order.fulfill(o, lines = D∪G∪V, warehouse = null, source = auto_*) → fulfilled → delivered
```

### 8.11 Returns

```
return.request(o, input{lines[{order_line_id, quantity, reason_code, comment?, photo_asset_ids?, resolution, exchange_variant_id?, exchange_quantity?}],
                        return_method?, customer_comment?}, actor):
    eligibility per line (BR-F18-50..52); on failure error RETURN_NOT_ALLOWED {line_id, reason: window_expired|not_delivered|non_returnable|quantity_exceeded|resolution_not_allowed}
    r = insert order_return(number = allocate_number('return'), status = requested, requested_by, return_method default by settings,
                            return_warehouse_id = s.default_return_warehouse_id ?? first fulfilled warehouse)
    insert return lines (value_amount = refundable value §8.12 for requested qty)
    if not s.return_requires_approval or actor is staff with auto_approve: approve(r, all)
    emit order.return.requested

approve(r, lines_qty?, return_method?, warehouse?): r.status = approved; quantity_approved; return_deadline_at = now + return_ship_by_days
    paid_by = s.return_shipping_paid_by == 'by_reason' ? (any line reason.fault in (merchant, carrier) ? merchant : customer) : setting
    r.return_shipping_fee_amount = (paid_by == customer and label issued by merchant) ? s.return_shipping_fee_amount : 0
    r.restocking_fee_amount = round(s.restocking_fee_percent/100 × Σ value of approved lines whose reason.fault = customer)
    if s.return_label_mode == 'auto' and return_method in (label, paperless_code): F17.purchase_return(r)   (async)
    emit order.return.approved; F19 notifies with label / code / instructions
receive(r, items[{return_line_id, quantity_received, condition, restock_decision?, restock_warehouse_id?, note?}]):
    for item: require Σ received ≤ approved; line.quantity_received += q
        decision = item.restock_decision ?? reason.default_restock_decision
        if decision == restock: F10.restock(return_restock, warehouse = item.restock_warehouse_id ?? r.return_warehouse_id, q); line.quantity_restocked += q
        order_line.quantity_returned += q; fulfillment_line.quantity_returned += q
    if all approved received or input.close_remaining: r.status = received; received_at; recompute_status(o)
    emit order.return.received
complete(r, overrides?{refund_method_overrides, fee waivers, amounts}):
    require status received (or approved with keep_item)
    groups by resolution:
      refund lines → order_refund.create(method original_payment, return_id, lines (received qty), fees_amount = −(fees)), execute
      store_credit lines → order_refund.create(method store_credit, …, store_credit_bonus_amount = pct × amount), execute (F13 credit)
      exchange lines → create_exchange_order(r, lines) (§8.13)
      none → nothing
    r.status = completed; completed_at; emit order.return.completed (data.resolutions)
```

### 8.12 Refund calculation

#### 8.12.1 Line amounts (cumulative proportional — exact to the cent)

Definitions for line `l`: `n = l.quantity − l.quantity_cancelled` (effective units), `T = l.total_price_gross_amount` (current line total: includes line discounts, allocated order discounts and tax; already reduced by partial cancellations), `k_prev = l.quantity_refunded` (units refunded so far, **excluding** cancellation refunds), `P = Σ amounts of previous non-cancellation refund lines of l` (non-failed, non-cancelled). Refundable units are fulfilled units: `k ≤ l.quantity_fulfilled − k_prev` (unfulfilled units are settled through cancellation, never through quantity refunds).

```
share(m)        = round_half_up(T × m / n, currency.decimals)
remaining(l)    = T − P
amount_gross(k) = (k_prev + k == n) ? remaining(l)                      -- last units take the exact remainder
                : min(remaining(l), share(k_prev + k) − share(k_prev))
tax(k)          = (k_prev + k == n) ? l.tax_amount − Σ previous refund-line tax of l
                : round_half_up(l.tax_amount × (k_prev + k) / n) − round_half_up(l.tax_amount × k_prev / n)
net(k)          = amount_gross(k) − tax(k)
```
Property: refunding all units over any number of refunds sums exactly to `T` (and tax to `l.tax_amount`).

Example: line 3 units, total 100.00 (after allocated order discount); refund 1 unit → 33.33; another 1 → 66.67 − 33.33 = 33.34; last → 100.00 − 66.67 = 33.33. Σ = 100.00.

Amount-only line refunds (`quantity = 0`, price adjustment): staff enters amount ≤ `remaining(l)`; tax split proportional to `l.tax_amount / T`. Cancellation refund lines (`is_cancellation = true`, §8.8) carry the removed share and do not change `quantity_refunded`.

#### 8.12.2 Shipping, fees, totals, caps

```
refundable_shipping = o.shipping_gross_amount − Σ previous refunds.shipping_amount (non-failed/cancelled)
fees = −(restocking_fee + return_shipping_fee) for return-based refunds (waivable)
computed = Σ line amounts + shipping_amount + fees
amount = computed + adjustment_amount (staff manual override, can be ±, final amount > 0)
caps (BR-F18-59): amount ≤ remaining_refundable_total = o.total_gross − Σ granted non-failed refunds
                  method original_payment: amount ≤ Σ over transactions (charged − refund_pending)
tax for credit note: tax_amount = Σ line tax + shipping tax share (shipping_tax_amount × shipping_amount / shipping_gross)
                     + adjustment tax (proportional to order total tax ratio); amount_net = amount − tax_amount
```

#### 8.12.3 Allocation over payment instruments

Default refund destination order when the order was paid with several instruments (customizable in the dialog):

```
plan_refund(o, amount, method):
    if method == original_payment:
        txs = transactions with refundable > 0 ordered by: same method as the line's payment? n/a → created_at DESC (latest first)
        allocate greedily: alloc[t] = min(remaining, t.charged − t.refund_pending); remaining −= …
        if remaining > 0: error AMOUNT_GREATER_THAN_AVAILABLE {available} (staff may split into store credit / gift card)
    if method == gift_card:
        if o.gift_card_tender_amount − Σ prior gift-card refunds > 0 and target not specified: credit original card(s) (F13 gift_card.credit) up to their tender
        else: issue new card (F13 gift_card.issue_for_refund)
    if method == store_credit: F13 store_credit.credit(customer, currency, amount + bonus, source = refund|return_resolution)
    if method == manual: record (manual_reference), status succeeded immediately (staff attests offline payment)
```

"Proportional to tenders" option (`split_mode = proportional`): split `amount` across instrument groups (transactions, gift cards, store credit) proportionally to what each paid (cumulative-proportional rounding as in §8.12.1 with largest remainder to the largest payer).

#### 8.12.4 Execution

```
execute(r):
    r.status = pending; r.requested_at = now()
    switch r.method:
      original_payment: for (t, a) in r.transaction_allocations: F16.transaction.request_refund(t, a, order_refund_id = r.id, lines = r.lines)
                        -- results arrive via payment.transaction.refunded/failed events (sync or async)
      gift_card / store_credit / manual: perform synchronously; allocations succeeded; r.status = succeeded
on F16 refund event for (t, order_refund_id = r.id): update allocation status; if all succeeded → succeeded; if any failed → failed
on r → succeeded:
    for rl in r.lines where not rl.is_cancellation: line.quantity_refunded += rl.quantity
    recompute_payment(o); event refund_succeeded; emit order.refunded {refund, is_full}
    side effects: F07 revoke digital links for fully refunded digital lines; F13 deactivate unused purchased gift cards fully refunded
    credit note per BR-F18-69; F19 notification if notify_customer
```

### 8.13 Exchanges

```
create_exchange_order(r, xlines):
    o = r.order
    credit = Σ refundable value of returned units on xlines (§8.12.1 for received qty) − proportional fees
    e = new sales_order(origin = reissue, reissue_reason = exchange, original_order_id = o.id, source_return_id = r.id,
                        channel = o.channel, customer/addresses/delivery copied (staff may edit before confirm), status unconfirmed→auto)
    lines: for each xline: exchange_variant × exchange_quantity priced at CURRENT channel price (price list for customer), F13 promotions not applied
           (exchange pricing policy `exchange_price_mode` = current_price (default) | original_unit_price (same product size/color swap at no difference))
    shipping: free (merchant policy for exchanges, v1)
    taxes computed (F12)
    tender: exchange credit applied as an internal payment transaction: F16.payment.mark_as_paid(e, min(credit, e.total_gross), reference = "Exchange from " + o.number + "/" + r.number, kind = exchange_credit)
    difference = e.total_gross − credit
       > 0: customer pays difference → F16 payment link (e.payment_due_at = +7 d); exchange shipped only after payment (fulfillment rule BR-F18-39)
       < 0: refund −difference on ORIGINAL order (order_refund method per return line resolution preference: original_payment default; store_credit if chosen)
       = 0: nothing
    F10.allocate_order(e); line event exchange_order_created on both orders; r.exchange_order_id = e.id
    return line.exchange_order_line_id set
```
The original order's returned lines are **not** refunded for the portion consumed as exchange credit (the credit is recorded as an `order_refund` of method `manual` with `reason_code = return`, `manual_reference = "exchange:" + e.number` so that `total_refunded_amount` and analytics reflect the returned value — marked `is_exchange_credit` in metadata). F22 treats exchange credit refunds and exchange order revenue consistently (net effect = price difference).

### 8.14 Unpaid order lifecycle (jobs)

```
every minute:
  reminders: orders with payment_due_at not null, charge_status none|partial, status not in (cancelled, expired),
             and payment_reminders_sent < len(offsets) and now ≥ payment_due_at − offsets[sent] →
             F19 send template order_payment_reminder (payment link refreshed via F16), sent++ , event payment_reminder_sent, emit order.payment_reminder_due
  expiry:    now ≥ payment_due_at and charge_status none and authorize_status none and no fulfillments →
             expire(o): F10 deallocate/release, F13 release, status expired, expired_at, emit order.expired (F19 notifies)
             (partial payments ⇒ no auto-expiry; staff alerted `order.payment_overdue`)
  drafts:    status draft and draft_expires_at ≤ now and no outstanding payment link → delete draft (event before delete in audit), emit draft_order.deleted {reason: expired}
  cleanup:   expired orders with no transactions and expired_at ≤ now − delete_expired_orders_after_days → hard delete
```

Reminder order: the offsets are taken largest first (`{1440, 4320}` ⇒ 3 days, then 1 day before the due date); a run that finds several offsets passed sends one reminder and sets `payment_reminders_sent` to the number passed. Reminders stop at the due date. The overdue alert is raised once per due date (`payment_overdue_at`) for every open order the due date passed without it expiring (partial charge, an authorization or a fulfillment).

### 8.15 Risk assessment & hold

```
after order.created (async):
    signals = built-in checks:
        - payment: F16 transaction method_details.avs_result/cvc_result mismatch, 3DS not used for high amounts
        - velocity: > 3 orders from same email/IP-hash/card fingerprint in 1 h
        - address: billing country ≠ IP country (geo from F24 if available), shipping to known freight forwarder (list), PO box for high value
        - customer: first order & total > p95 order value of channel
        - email: disposable domain list
    built-in score = weighted sum (configurable later; v1 fixed weights) → level: <30 low, 30–69 medium, ≥70 high
    if app subscribed to sync extension `order.assess_risk` (exclusive per channel, 10 s, fail-open): use app result {level, score, signals, recommendation: accept|review|cancel}
    store risk_*; event risk_assessed; emit order.risk_assessed
    if level ≥ s.hold_risk_level (none = never) or recommendation == review: place_hold(o, risk_review)
    recommendation == cancel: place_hold + staff alert (never auto-cancel in v1)
place_hold(o, reason, note): is_on_hold = true; hold_*; event hold_placed; emit order.hold_placed; F16 auto-capture paused
release_hold(o, note): permission orders:release_hold; is_on_hold=false; event hold_released; emit order.hold_released; resume auto-confirm/auto-fulfill/capture
```

### 8.16 Invoice generation

```
request_invoice(o, kind = invoice|proforma, trigger = manual|auto):
    s = settings; if s.invoice_provider == none and trigger == manual and actor uploads → provider manual_upload
    inv = insert order_invoice(kind, status requested, provider)
    switch provider:
      internal:
          inv.number = allocate_number(kind); inv.issued_on = today(store tz); inv.sale_date = o.paid_at?.date ?? o.placed_at.date
          inv.content_snapshot = build_content(o)         -- seller (F05), buyer (billing), lines (net/tax/gross per rate), shipping, discounts, tax summary, payment status
          inv.status = issued; enqueue render_pdf(inv) → F09 private asset (template: store branding, locale = customer_locale)
      app: call sync extension `invoice.generate` (exclusive, 20 s) with content_snapshot draft → {number, pdf_url | pdf_base64, external_id} → issued
           (async apps may respond 202 and later call `order_invoice.update(status issued, number, url)`)
      integration: F24 connector `invoicing.create_invoice(content)` → number, external_id, pdf → issued
      manual_upload: staff provides number + file → issued
    on issued: event invoice_generated; emit order.invoice.issued; if s.auto_send_invoice: send_invoice(inv)
    on failure: status failed, error; event invoice_failed; retry with backoff (3×) for app/integration
credit_note(o, refund): same with kind credit_note, refund_id, corrects_invoice_id, negative amounts from refund lines/shipping/adjustment
send_invoice(inv, to = o.customer_email): F19 transactional template `order_invoice` with secure download link (signed, 7 days) → sent_at, sent_count++
```

### 8.17 Number allocation

```
allocate_number(kind, o or ctx):
    fmt = F05.store_settings.number_formats[kind]           -- {format, start, reset, scope}
    scope_key = fmt.scope == 'channel' ? o.channel_id : 'environment'     -- F05 sequenceKey()
    period_key = fmt.reset == 'yearly' ? yyyy(now, store tz) : fmt.reset == 'monthly' ? yyyy-mm : 'all'
    INSERT INTO order_number_sequence(environment_id, kind, scope_key, period_key, next_value)
        VALUES (:env, :kind, :scope, :period, :start + 1)
        ON CONFLICT (environment_id, kind, scope_key, period_key) DO UPDATE SET next_value = order_number_sequence.next_value + 1, updated_at = now()
        RETURNING next_value − 1 AS seq
    return F05.render_number(fmt.format, seq, {channel_code, order_number, date})
fulfillment numbers: seq = o.next_fulfillment_seq (incremented under order row lock), rendered with fmt 'fulfillment'
```
Uniqueness collisions (format change producing an existing number) ⇒ retry with next value up to 5 times, then `NUMBER_FORMAT_COLLISION` (F05 validation prevents most cases). The upsert takes `greatest(next_value, start)` so a raised `start` (F05 allows increases) takes effect; non-production environments prefix the rendered number with `non_production_number_prefix` (F05 §5.1.2). F05 reads the sequences through its `NumberSequences` port, implemented by F18.

### 8.18 Picking list & packing slip

```
picking_list(order_ids ≤ 500 | filter, warehouse_id, group_by = bin|order|product):
    rows = Σ allocations (F10) for unfulfilled quantities of orders, at warehouse
    produce PDF/CSV: bin_location, sku, product/variant name, image (pdf), total qty, per-order breakdown (#number × qty)
    sorted by bin_location natural order, then sku
packing_slip(fulfillment): store logo/address (F05), order number, fulfillment number, customer & shipping address (or pickup point),
    lines (sku, name, attributes, qty, bin), customer note, gift message (line metadata), QR code with fulfillment id (scan to mark shipped)
```

### 8.19 Reassign customer & anonymization

```
order.reassign_customer(order_ids, customer_id, actor=system|staff): for o: old = o.customer_id; o.customer_id = new; event customer_changed; emit order.updated {changes.customer_id}
anonymize(o):   -- F14 GDPR erasure or catalog_settings.order_pii_anonymize_after_days
    customer_email → 'anon-<hash8>@anonymized.invalid'; customer_phone, customer_note, gift_message, client_ip, client_user_agent → NULL
    billing/shipping addresses → keep country, country_area, postal_code (first 2 chars), city; other fields '—'; vat_id kept if B2B (legal) per F14 policy
    notes containing PII are not parsed (staff responsibility) — order_event.message of note_added redacted to '[redacted]'
    F17 labels redacted (F17 §14); invoices: content_snapshot kept (legal retention) unless jurisdiction setting allows redaction
    o.anonymized_at = now(); event metadata_updated? → emit order.anonymized
```

---

## 9. API

Conventions per 01 §11. IDs: `ord_`, `orl_`, `ful_`, `ret_`, `rfd_`, `oin_`, `oed_`. Orders are also addressable by `number` (`#1042` or `number:1042`) and `ext:<external_reference>`. All mutations accept `expected_version` (order version) and `Idempotency-Key`.

### 9.1 Output shapes (abridged)

```json
// OrderOutput
{
  "id": "ord_7Gm…", "number": "1042", "draft_number": null, "status": "partially_fulfilled", "origin": "checkout",
  "channel": { "id": "chn_PL…", "slug": "pl", "currency": "PLN" },
  "customer": { "id": "cus_…", "email": "anna@example.com", "first_name": "Anna", "last_name": "Nowak", "is_guest": false },
  "customer_email": "anna@example.com", "customer_phone": "+48600100200", "customer_locale": "pl-PL",
  "customer_note": "Proszę dzwonić przed dostawą",
  "billing_address": { "first_name": "Anna", "last_name": "Nowak", "street_address_1": "ul. Długa 1", "city": "Warszawa",
                       "postal_code": "00-950", "country": "PL", "phone": "+48600100200", "vat_id": null },
  "shipping_address": { "…": "Address VO" },
  "lines": [ {
      "id": "orl_…", "variant_id": "var_…", "product_id": "prd_…", "product_name": "Basic Tee", "variant_name": "Black / M",
      "translated_product_name": "Koszulka Basic", "sku": "TSHIRT-BLK-M", "attributes": [ { "name": "Color", "values": ["Black"] } ],
      "thumbnail_url": "https://…", "quantity": 3, "quantity_cancelled": 0, "quantity_fulfilled": 2, "quantity_to_fulfill": 1,
      "quantity_returned": 0, "quantity_refunded": 0, "quantity_allocated": 1, "quantity_backordered": 0,
      "undiscounted_unit_price": { "net": "65.04", "gross": "80.00", "currency": "PLN" },
      "unit_price": { "net": "52.03", "gross": "64.00" }, "unit_discount": { "amount": "16.00", "type": "percentage", "value": "20", "reason": "Winter sale" },
      "line_subtotal": { "net": "156.10", "gross": "192.00" }, "order_discount_allocated": "19.20",
      "total_price": { "net": "140.49", "gross": "172.80" }, "tax": { "rate": "23.0000", "amount": "32.31", "class": "Standard", "country": "PL" },
      "is_gift": false, "is_gift_card": false, "is_preorder": false, "bundle_parent_line_id": null,
      "fulfillment_status": "partially_fulfilled", "unit_cost": { "amount": "21.40" }
  } ],
  "discounts": [ { "id": "…", "scope": "order", "source": "voucher", "voucher_code": "WELCOME10", "name": "Welcome 10 %",
                   "value_type": "percentage", "value": "10", "amount": "19.20", "allocations": [ { "line_id": "orl_…", "amount": "19.20" } ] } ],
  "delivery": { "type": "pickup_point", "method": { "id": "shm_…", "name": "InPost Paczkomat 24/7" },
                "pickup_point": { "id": "inpost:WAW23M", "name": "WAW23M", "address": { "…": "" } },
                "estimate": { "min_date": "2026-12-04", "max_date": "2026-12-05" } },
  "totals": {
    "undiscounted_subtotal": { "net": "195.12", "gross": "240.00" }, "subtotal": { "net": "156.10", "gross": "192.00" },
    "order_discount": "19.20", "line_discount": "48.00", "shipping": { "net": "11.37", "gross": "13.99", "tax_rate": "23.0000", "discount": "0.00" },
    "total": { "net": "151.86", "gross": "186.79" }, "tax": "34.93", "total_discount": "67.20"
  },
  "payment": { "charge_status": "full", "authorize_status": "full", "refund_status": "none",
               "total_authorized": "0.00", "total_charged": "186.79", "total_refunded": "0.00", "total_refund_pending": "0.00",
               "gift_card_tender": "0.00", "store_credit_tender": "0.00", "charge_basis": "186.79", "amount_due": "0.00",
               "payment_method_summary": "BLIK", "payment_due_at": null, "transactions": [ "… F16 TransactionOutput" ] },
  "shipment_status": "partially_shipped",
  "fulfillments": [ { "id": "ful_…", "number": "1042-1", "status": "shipped", "warehouse": { "id": "wh_…", "name": "Warsaw DC" },
                      "lines": [ { "order_line_id": "orl_…", "quantity": 2 } ], "carrier": "inpost", "tracking_number": "6200…",
                      "tracking_url": "https://inpost.pl/sledzenie-przesylek?number=6200…", "labels": ["lbl_…"], "shipped_at": "…" } ],
  "returns": [], "refunds": [], "invoices": [],
  "risk": { "level": "low", "score": "12.00", "signals": [] }, "is_on_hold": false, "hold": null,
  "tags": ["vip"], "is_test": false, "public_token": "4xP…", "external_reference": null,
  "placed_at": "2026-12-02T10:15:00Z", "confirmed_at": "2026-12-02T10:15:00Z", "paid_at": "2026-12-02T10:15:30Z",
  "metadata": {}, "private_metadata": {}, "version": 14,
  "available_actions": ["fulfill", "refund", "return", "cancel_items", "edit", "add_note", "hold", "request_invoice"]
}
```

`available_actions` is computed from status, payment, settings and caller permissions; the dashboard renders buttons from it. Values: `confirm`, `fulfill`, `capture`, `void`, `mark_as_paid`, `send_payment_link`, `refund`, `return`, `cancel`, `cancel_items`, `edit`, `add_note`, `hold`, `release_hold`, `request_invoice`, `reactivate` (expired orders, F18.14).

### 9.2 Admin — Orders (read & general)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `order.list` | filter (§9.2.1), sort `number|placed_at|total_gross|customer|status|updated_at`, search | OrderSummary connection (number, placed_at, customer, channel, status, charge/authorize/refund/shipment status, total, items count, tags, risk, hold, delivery type, fulfillment warehouses) | `orders:read` (channel-restricted) | — | |
| `order.get` | `id` / number / ext | OrderOutput | `orders:read` | — | `NOT_FOUND` |
| `order.timeline` | `id`, `types[]?`, paging | OrderEvent[] | `orders:read` | | |
| `order.add_note` | `id`, `message`, `is_customer_visible`, `notify_customer` | event | `orders:write` | `order.note_added` | `INVALID` (length) |
| `order.update_note` / `order.delete_note` | `event_id`, `message` | event | `orders:write` (author or `orders:manage_notes`) | `order.note_updated` | `NOTE_EDIT_WINDOW_PASSED` |
| `order.update_meta` | `id`, `metadata?`, `private_metadata?`, `tags_add[]`, `tags_remove[]`, `external_reference?`, `customer_note?` | OrderOutput | `orders:write` | `order.updated` | `UNIQUE` |
| `order.confirm` | `id` | OrderOutput | `orders:write` | `order.confirmed` | `STATE_TRANSITION`, `ORDER_ON_HOLD` |
| `order.place_hold` / `order.release_hold` | `id`, `reason`, `note` | OrderOutput | `orders:write` / `orders:release_hold` | `order.hold_placed` / `order.hold_released` | `STATE_TRANSITION` |
| `order.reassign_customer` | `order_ids[≤100]`, `customer_id` (internal for F14; admin with `customers:write`) | results | `orders:write` + `customers:write` | `order.updated` | |
| `order.resend_confirmation` | `id`, `to_email?` | `{message_id}` | `orders:write` | `order.notification_requested` | |
| `order.regenerate_token` | `id` | `{public_token}` | `orders:write` | `order.updated` | |
| `order.mark_as_paid` | `id`, `amount?` (default amount_due), `reference`, `note` | OrderOutput | `payments:mark_as_paid` (F16 BR-F16-31) | (F16 events) → `order.paid` | `MARK_AS_PAID_DISABLED`, `NOTHING_DUE` |
| `order.capture` | `id`, `amount?` | OrderOutput | `payments:capture` | F16 | `ORDER_ON_HOLD`, `NOTHING_TO_CAPTURE` |
| `order.void` | `id` | OrderOutput | `payments:capture` | F16 | `NOTHING_TO_VOID` |
| `order.send_payment_link` | `id`, `amount?` (default amount_due), `expires_in_hours ≤ 168` | `{url, expires_at}` | `orders:write` | `order.payment_link_sent` | `NOTHING_DUE` |
| `order.reactivate` | `id` (expired) | OrderOutput | `orders:write` | `order.reactivated` | `INSUFFICIENT_STOCK`, `STATE_TRANSITION` |
| `order.create` | full order input (channel, customer/email, addresses, lines with prices or `price: "auto"`, discounts, delivery, transactions?) — API orders priced like drafts unless `prices_provided = true` (F18.17 builds the `draft_order.create` input + `allow_oversell`, `notify_customer`; `prices_provided` and transactions later, see build notes) | OrderOutput | `orders:write` + `draft_orders:write` | `order.created` | as draft complete |
| `order.import` | `orders[≤50]` historical (status, number?, lines with snapshot prices, fulfillments, transactions, refunds, invoices, events, `stock_policy: skip|allocate|deduct`, `created_at`; F18.17 builds `placed_at`, `cancelled`, lines with `quantity_fulfilled`, shipping, `paid_amount` and `stock_policy: skip` only) | per-item results | `imports:run` + `orders:write` | `order.imported` (not `order.created` unless `emit_created = true`) | per item `INVALID`, `UNIQUE (number)` |
| `order.reissue` | `id`, `reason: replacement|reship`, `lines[{order_line_id, quantity}]`, `charge: free|full_price` | new draft order (reissue) | `draft_orders:write` | `draft_order.created` | |
| `order.anonymize` | `id` (internal for F14) | OrderOutput | `customers:erase` | `order.anonymized` | |
| `order.bulk_action` | `ids[≤100]`, `action: confirm|cancel|add_tags|remove_tags|place_hold|release_hold|capture|mark_as_paid|request_invoice|send_invoice|archive_view?`, params | per-item results | per action | per item | per item |

#### 9.2.1 Order list filter

```json
{
  "search": "anna@ 6200 TSHIRT",                 // number, email, name, phone, SKU, tracking, ext ref
  "channel_ids": ["chn_…"],
  "status": ["unfulfilled","partially_fulfilled"],
  "charge_status": ["full"], "authorize_status": [], "refund_status": [], "shipment_status": [],
  "origin": ["checkout","draft"],
  "placed_at": { "gte": "2026-11-01T00:00:00Z", "lte": "2026-12-01T00:00:00Z" },
  "updated_at": null,
  "total_gross": { "gte": "100.00", "lte": null },
  "customer_id": null, "customer_email": null, "is_guest": null,
  "country": ["PL"], "delivery_type": ["pickup_point"], "shipping_method_ids": [], "warehouse_ids": [],
  "carrier": [], "has_tracking": null,
  "tags_any": ["vip"], "tags_all": [], "tags_none": [],
  "risk_level": ["high"], "is_on_hold": null, "hold_reason": [],
  "has_open_return": null, "has_refund": null, "has_invoice": null,
  "voucher_codes": [], "promotion_ids": [], "gift_card_used": null,
  "product_ids": [], "variant_ids": [], "skus": [],
  "payment_due_before": null, "is_overdue": null, "is_test": false,
  "promised_delivery_before": null, "is_late": null,                         // promised max date passed and not delivered
  "metadata": { "key": "value" }
}
```

### 9.3 Admin — Draft orders

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `draft_order.list` | filter `{search, channel_ids, customer_id, created_by, created_at, expires_before}` | drafts | `draft_orders:read` | | |
| `draft_order.create` | `channel_id`, `customer_id?` / `customer_email?`, `billing_address?`, `shipping_address?`, `lines[{variant_id, quantity, price_override?, price_override_reason?, metadata?}]`, `voucher_codes[]`, `manual_discounts[]`, `delivery {option_id, pickup_point_id?, price_override?}`, `customer_note`, `customer_locale`, `tags`, `metadata`, `from_order_id?` (copy lines) | OrderOutput (draft) | `draft_orders:write` (+ `draft_orders:override_price` for overrides) | `draft_order.created` | `VARIANT_NOT_IN_CHANNEL`, `INVALID`, `VOUCHER_NOT_APPLICABLE` (F13 reason codes), `PERMISSION_DENIED` |
| `draft_order.update` | `id`, partial (customer, addresses, note, locale, tags, metadata, `save_addresses_to_customer?`) | draft | `draft_orders:write` | `draft_order.updated` | |
| `draft_order.lines_add` | `id`, `lines[]` | draft | `draft_orders:write` | `draft_order.updated` | |
| `draft_order.line_update` | `id`, `line_id`, `quantity?`, `price_override?`, `reason?`, `metadata?` | draft | `draft_orders:write` (+ override perm) | | `PRICE_OVERRIDE_REASON_REQUIRED` |
| `draft_order.line_remove` | `id`, `line_id` | draft | `draft_orders:write` | | |
| `draft_order.apply_voucher` / `remove_voucher` | `id`, `code` | draft (+ F13 explanation on failure) | `draft_orders:write` | | `VOUCHER_NOT_APPLICABLE {reason_codes}` |
| `draft_order.set_manual_discount` / `remove_manual_discount` | `id`, `scope: order|line`, `line_id?`, `value_type`, `value`, `reason` | draft | `draft_orders:write` + `discounts:apply_manual` | | `INVALID` (percentage > 100, fixed > subtotal) |
| `draft_order.delivery_options` | `id` | DeliveryOption[] (incl. unavailable with reasons) | `draft_orders:read` | | |
| `draft_order.set_delivery` | `id`, `option_id` (null removes the delivery), `no_shipping?` (only with `option_id: null`; + override perm), `pickup_point_id?`, `price_override?`, `reason?` | draft | `draft_orders:write` | | `OPTION_NO_LONGER_AVAILABLE`, `PICKUP_POINT_REQUIRED` |
| `draft_order.refresh_prices` | `id` | draft | `draft_orders:write` | | |
| `draft_order.calculate` | `id` | draft totals (no persist) | `draft_orders:read` | | `TAX_CALCULATION_FAILED` |
| `draft_order.complete` | `id`, `allow_oversell?`, `notify_customer?` | OrderOutput | `draft_orders:complete` | `draft_order.completed`, `order.created` | `DRAFT_INCOMPLETE {missing: [email, billing_address, shipping_address, delivery, lines]}`, `INSUFFICIENT_STOCK`, `TAX_CALCULATION_FAILED`, `DISCOUNT_NO_LONGER_AVAILABLE` |
| `draft_order.send_payment_link` | `id`, `mode: complete_now|complete_on_payment`, `expires_in_hours`, `message?` | `{url, expires_at}` | `draft_orders:complete` | `draft_order.payment_link_sent` | as complete |
| `draft_order.send_invoice` | `id`, `kind: proforma|invoice` (default `proforma`) | invoice | `draft_orders:complete` | `order.invoice.requested`, `order.invoice.sent` | `DRAFT_INCOMPLETE`, `INVOICE_PROVIDER_NOT_CONFIGURED` |
| `draft_order.delete` / `bulk_delete` | `id` / `ids[≤100]` | | `draft_orders:delete` | `draft_order.deleted` | `PAYMENT_LINK_OUTSTANDING` |

### 9.4 Admin — Edits & cancellation

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `order.edit_begin` | `id`, `reason?` | OrderEdit {id, operations: [], preview} | `orders:edit` | — | `EDIT_NOT_ALLOWED {reason: status|window|payment|hold}`, `EDIT_SESSION_EXISTS {edit_id}` |
| `order.edit_get` | `edit_id` | OrderEdit | `orders:read` | — | |
| `order.edit_stage` | `edit_id`, `operations[]`, `replace?` (replace the staged list instead of appending), `reevaluate_discounts?`, `recompute_shipping?` | OrderEdit with preview | `orders:edit` (+ `draft_orders:override_price` for overrides, `discounts:apply_manual` for manual discounts) | — | `INVALID_EDIT_OPERATION {index, code}` (QUANTITY_BELOW_FULFILLED, LINE_NOT_FOUND, DISCOUNT_NOT_FOUND, VARIANT_NOT_IN_CHANNEL, DELIVERY_OPTION_REQUIRED, ADDRESS_CHANGE_NOT_ALLOWED) |
| `order.edit_preview` | `edit_id` | preview | `orders:edit` | | `TAX_CALCULATION_FAILED` |
| `order.edit_commit` | `edit_id`, `balance_action? {type, mode}`, `allow_oversell?`, `notify_customer?` | OrderOutput + `{refund_id?, payment_link?}` | `orders:edit` (+ `orders:refund` when balance refund) | `order.updated`, `order.edited`, (refund/payment events) | `CONFLICT` (order changed), `INSUFFICIENT_STOCK`, `EDIT_EXPIRED` |
| `order.edit_delivery_options` | `edit_id`, `operations?` | `{options}` | `orders:edit` | | `EDIT_EXPIRED` |
| `order.edit_discard` | `edit_id` | | `orders:edit` | | |
| `order.update_address` | `id`, `kind`, `address` (shortcut = single-op edit with auto-commit when no price change) | OrderOutput | `orders:edit` | `order.updated` | as edit |
| `order.cancel` | `id`, `reason`, `note?`, `refund: auto|grant|none`, `notify_customer?` | OrderOutput (refund ids on the timeline) | `orders:cancel` (+ `orders:refund` if refund ≠ none) | `order.cancelled` | `ORDER_HAS_FULFILLMENTS`, `STATE_TRANSITION` |
| `order.cancel_lines` | `id`, `lines[{order_line_id, quantity}]`, `refund`, `notify_customer?` | OrderOutput | `orders:cancel` | `order.updated`, `order.lines_cancelled` | `QUANTITY_EXCEEDS_UNFULFILLED` |

### 9.5 Admin — Fulfillment

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `order.fulfill` | §8.9 input; `lines` may contain several warehouses via `fulfillments[{warehouse_id, lines[]}]` (one call → many fulfillments); `confirm_order?`, `allow_partial_bundle?` | `{fulfillments: Fulfillment[], order}` | `orders:fulfill` | `order.fulfillment.created` (+ fulfilled) | `ORDER_NOT_PAID`, `ORDER_ON_HOLD`, `QUANTITY_EXCEEDS_UNFULFILLED`, `INSUFFICIENT_STOCK {lines}`, `PREORDER_NOT_RELEASED`, `BUNDLE_INCOMPLETE`, `MIXED_FULFILLMENT_TYPES`, `WAREHOUSE_NOT_IN_CHANNEL` (warning) |
| `fulfillment.approve` | `id`, `allow_stock_to_be_exceeded?` | Fulfillment | `orders:fulfill` | `order.fulfillment.approved` | `STATE_TRANSITION`, `ORDER_ON_HOLD` |
| `fulfillment.confirm_packed` | `id`, `tracking?`, `parcels?` | Fulfillment | `orders:fulfill` | `order.fulfillment.fulfilled` | |
| `fulfillment.set_tracking` | `id`, `tracking_number` (null clears it; F17 clears the number of a voided label), `tracking_url?`, `carrier?`, `notify_customer?` | Fulfillment | `orders:fulfill` | `order.fulfillment.tracking_updated` | `DUPLICATE_TRACKING_NUMBER` (warning) |
| `fulfillment.mark_shipped` | `id`, `shipped_at?`, `notify_customer?` | Fulfillment | `orders:fulfill` | `order.fulfillment.shipped` | `STATE_TRANSITION` |
| `fulfillment.mark_ready_for_pickup` | `id` | Fulfillment (+ pickup code) | `orders:fulfill` | `order.fulfillment.ready_for_pickup` | |
| `fulfillment.mark_delivered` | `id`, `delivered_at?`, `pickup_code?`, `picked_up_by_name?` | Fulfillment | `orders:fulfill` | `order.fulfillment.delivered` | `INVALID_PICKUP_CODE` |
| `fulfillment.cancel` | `id`, `restock`, `restock_warehouse_id?`, `reason`, `force?` | Fulfillment | `orders:fulfill` | `order.fulfillment.cancelled` | `STATE_TRANSITION`, `FULFILLMENT_DELIVERED` |
| `fulfillment.packing_slip` | `id` | signed URL | `orders:read` | | |
| `order.picking_list` | `order_ids[≤500]` or filter, `warehouse_id`, `group_by`, `format: pdf|csv` | signed URL | `orders:read` | | |
| `order.bulk_fulfill` | `order_ids[≤100]` or filter, `warehouse_strategy: allocated|single(wh)`, `only_fully_available`, `buy_labels?: {use_method_defaults}`, `dry_run` | F23 bulk operation (or preview: per order fulfillable lines, skipped reasons, label cost estimate) | `orders:fulfill` (+ `shipping:labels`) | per order | |

### 9.6 Admin — Returns

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `return.list` | `status[]`, `order_id`, `customer_id`, `reason_id[]`, `resolution[]`; filter also `channel_id`, `warehouse_id`, `requested_at`, `overdue` (open for more than 7 days); `has_label` with the labels (F17) | returns with `channel_id` and `customer {id, name, email}` | `returns:read` | | |
| `return.get` | `id` | ReturnOutput (lines with eligibility, values, label, refunds, exchange order) | `returns:read` | | |
| `return.eligibility` | `order_id` | `[{order_line_id, returnable_quantity, window_ends_at, reasons_not_returnable[]}]` | `returns:read` | | |
| `return.create` | `order_id`, `lines[]`, `return_method`, `return_warehouse_id?`, `approve_now?`, `override_policy?` | Return | `returns:write` (+ `returns:override_policy`) | `order.return.requested` (+approved) | `BUNDLE_RETURN_INCOMPLETE`, `RETURN_NOT_ALLOWED {line_id, reason}`, `RETURN_REASON_DETAILS_REQUIRED` |
| `return.approve` | `id`, `lines[{return_line_id, quantity_approved}]?`, `return_method?`, `return_warehouse_id?`, `waive_fees?` | Return | `returns:approve` | `order.return.approved` | `STATE_TRANSITION` |
| `return.reject` | `id`, `rejection_reason`, `notify_customer` | Return | `returns:approve` | `order.return.rejected` | |
| `return.issue_label` | `id`, `carrier_account_id?`, `service_code?`, `paperless?` | Label | `returns:write` + `shipping:labels` | F17 events | |
| `return.mark_in_transit` | `id`, `tracking_number?`, `carrier?` (customer-provided) | Return | `returns:write` (F17 internal) | `order.return.in_transit` | |
| `return.mark_arrived` | `id` (F17 internal: carrier delivered) | Return | internal | (timeline only) | |
| `return.receive` | `id`, `items[]` (§8.11), `close_remaining?` | Return | `returns:receive` | `order.return.received` | `RECEIVE_EXCEEDS_APPROVED` |
| `return.update_lines` | `id`, `lines[{return_line_id, resolution?, exchange_variant_id?, exchange_quantity?, restock_decision?}]` | Return | `returns:write` | | `RESOLUTION_NOT_ALLOWED` |
| `return.preview_resolution` | `id` | `{currency, basis: received\|approved\|requested, refunds: [{method, amount, lines, fees}], store_credit: {amount, bonus, fees}, exchange: {lines, total, credit, difference, fees}, problems[]}` | `returns:read` | | |
| `return.complete` | `id`, `overrides?` | Return + refunds + exchange order | `returns:write` + `orders:refund` | `order.return.completed`, `order.refunded`… | `AMOUNT_GREATER_THAN_AVAILABLE`, `STORE_CREDIT_REQUIRES_CUSTOMER` |
| `return.cancel` | `id`, `reason` | Return | `returns:write` | `order.return.cancelled` | `STATE_TRANSITION` (received/completed) |
| `channel_order_settings.bulk_update` | `[{channel_id, fields…, expected_version}]` (≤ 100) | `[ChannelOrderSettings]` | `orders:settings` (+ channel access per row) | `channel.settings_updated` per channel | per-row `CONFLICT`, `INVALID`, `PERMISSION_DENIED` |
| `return_reason.list/create/update/delete/translate` | §5.9 | | read `returns:read`; write `returns:settings` | | `DEPENDENCY` (used → deactivate) |

### 9.7 Admin — Refunds

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `order_refund.calculate` | `order_id`, `lines[{order_line_id, quantity, amount?}]`, `include_shipping: bool | shipping_amount`, `fees?`, `adjustment_amount?`, `method`, `split_mode: latest_first|proportional|manual`, `allocations?` | preview `{lines: [{line_id, quantity, amount, net, tax}], shipping, fees, adjustment, amount, tax, allocations: [{instrument, amount, available}], caps, warnings: [ITEMS_NOT_RETURNED]}` | `orders:refund` | — | `AMOUNT_GREATER_THAN_AVAILABLE`, `SHIPPING_COSTS_ALREADY_GRANTED`, `REFUND_UNFULFILLED_USE_CANCEL` |
| `order_refund.create` | same as calculate + `reason`, `reason_code`, `reason_customer_visible`, `notify_customer`, `execute: bool (default true)`, `idempotency_key` | Refund | `orders:refund` (+ `store_credit:write` for store credit, `gift_cards:write` for gift card) | `order.refund.granted` (+ execution events) | as calculate, `NOTHING_TO_REFUND`, `STORE_CREDIT_REQUIRES_CUSTOMER` |
| `order_refund.update` | `id` (granted only), fields | Refund | `orders:refund` | `order.refund.updated` | `STATE_TRANSITION` |
| `order_refund.execute` | `id` | Refund | `orders:refund` | `order.refund.requested` | `STATE_TRANSITION` |
| `order_refund.retry` | `id`, `reroute_failed_to?: store_credit|manual|gift_card` | Refund | `orders:refund` | | |
| `order_refund.cancel` | `id` (granted or failed) | Refund | `orders:refund` | `order.refund.cancelled` | |
| `order_refund.record_manual` | `order_id`, `amount`, `manual_reference`, lines?, reason | Refund (succeeded) | `orders:refund` | `order.refunded` | |

### 9.8 Admin — Invoices

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `order_invoice.list` | filter `{order_id, kind, status, issued_on range, number}` | invoices | `orders:read` | | |
| `order_invoice.request` | `order_id`, `kind: invoice|proforma` | Invoice | `orders:write` | `order.invoice.requested` | `INVOICE_ALREADY_EXISTS`, `INVOICE_PROVIDER_NOT_CONFIGURED` |
| `order_invoice.create_credit_note` | `order_id`, `refund_id` | Invoice | `orders:refund` | `order.invoice.requested` | `NO_INVOICE_TO_CORRECT` |
| `order_invoice.upload` | `order_id`, `kind`, `number`, `asset_id` or `external_url`, `issued_on` | Invoice (issued) | `orders:write` | `order.invoice.issued` | `UNIQUE` |
| `order_invoice.update` | `id`, `status?`, `number?`, `asset_id?`, `external_url?`, `error_message?` (apps completing async generation) | Invoice | `orders:write` (apps) | `order.invoice.issued` / `order.invoice.failed` | |
| `order_invoice.send` | `id`, `to_email?` | Invoice | `orders:write` | `order.invoice.sent` | `INVOICE_NOT_ISSUED` |
| `order_invoice.void` | `id`, `reason` | Invoice | `orders:write` | `order.invoice.voided` | |
| `order_invoice.download` | `id` | signed URL (15 min) | `orders:read` | | |

### 9.9 Admin — Settings

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `channel_order_settings.get` | `channel_id` | settings | `channels:read` | | |
| `channel_order_settings.update` | `channel_id`, partial, `expected_version` | settings | `orders:settings` | `channel.order_settings_updated` | `INVALID` (ranges, offsets < expiry, warehouse/carrier refs) |
| `order_number_sequence.get` | `kind`, `channel_id?` | `{current_period, next_value, preview}` | `settings:read` | | |

### 9.10 Sync extension points (owned by F18, registered in F04)

| Key | Trigger | Request `data` | Response | Multiplicity | Timeout | Failure |
|---|---|---|---|---|---|---|
| `order.assess_risk` | After order creation (async job `orders.risk`, not blocking checkout) | `{order: OrderOutput (no internal notes), customer: {id, orders_count, first_order_at}, client: {ip, user_agent}, payment: transactions summary}` | `{level: low|medium|high, score: 0–100, signals: [{code, label, severity}], recommendation: accept|review|cancel}` | exclusive per channel (`channel_order_settings.risk_app_id`) | 10 s | fail-open: built-in score only |
| `invoice.generate` | Invoice request with provider = app | `{kind, order: OrderOutput, content: content_snapshot (seller, buyer, lines, taxes), corrects_invoice?: {number, issued_on}, refund?: …}` | `{status: issued|pending, number?, pdf_base64? | pdf_url?, external_id?, external_url?}` | exclusive (`invoice_app_id`) | 20 s | `failed` + retry (3× backoff); `pending` ⇒ app later calls `order_invoice.update` |
| `order.calculate_taxes` | Draft/edit recalculation | (owned by F12/F04; listed for completeness) | | exclusive | 10 s | fail-closed |
| `order.filter_shipping_methods` | Draft/edit delivery options | (F17) | | chain | 5 s | fail-open |

### 9.11 Storefront API

| Op | Input | Output | Auth | Errors |
|---|---|---|---|---|
| `order.list_mine` | `channel?`, `status_group?: open|completed|cancelled`, paging | `[{id, number, placed_at, status_label, total, items_count, thumbnail_urls, shipment_status, can_return, can_cancel}]` | customer token | |
| `order.get_mine` | `id` or `number` | StorefrontOrder (no private metadata, no cost, no risk, no internal notes; includes customer-visible timeline, fulfillments with tracking (F17), invoices (id, kind, number, issued_on; the file through `order.invoice_download`), returns, refunds summary, download links (F07), `available_actions`) | customer token | `NOT_FOUND` |
| `order.get_by_token` | `token` | StorefrontOrder (addresses masked unless `email` param matches) | publishable + token | `NOT_FOUND` |
| `order.cancel_mine` | `id`/`token`+`email`, `reason?` | StorefrontOrder | customer token or token+email | `CANCEL_WINDOW_CLOSED`, `CANNOT_CANCEL` |
| `order.invoice_download` (POST `/orders/invoice-download`) | `invoice_id` with the customer token, or with the order `token` + `email` | signed URL (15 min) | customer token or token+email | `NOT_FOUND` |
| `order.reorder` | `id`/`token` | `{checkout_id, problems[]}` (F15 `checkout.create_from_order`: unavailable lines reported) | customer/token | |
| `order.pay` | `id`/`token` | payment session init data (F16) for `amount_due` | token | `NOTHING_DUE` |
| `return.eligibility_mine` | order id/token | lines with returnable qty, reasons (customer-selectable, translated), allowed resolutions, exchange options (variants of same product with availability), fees preview | customer/token | |
| `return.request_mine` | order id/token+email, lines (reason_code, comment, photo upload ids via F09 storefront upload), resolution, exchange variant, return_method (if choices) | StorefrontReturn {number, status, instructions, label_url?/return_code?} | customer/token | `BUNDLE_RETURN_INCOMPLETE`, `RETURN_NOT_ALLOWED`, `RETURN_REASON_DETAILS_REQUIRED` |
| `return.list_mine` / `return.get_mine` | | returns | customer/token | |
| `return.get_label` | return id + token | signed URL / `return_code` + QR payload | customer/token | `LABEL_NOT_AVAILABLE` |
| `return.cancel_mine` | return id | return | customer/token | `STATE_TRANSITION` |

Storefront order status labels (localized, F05 translations): `awaiting_payment`, `processing`, `partially_shipped`, `shipped`, `ready_for_pickup`, `delivered`, `cancelled`, `returned`, `partially_returned`, `refunded` — derived: cancelled/expired → cancelled; charge_status none & payment_due_at → awaiting_payment; else by shipment_status/status.

**Build notes (implementation, F18.16 — partial)**

- Built: `order.get_mine` (`GET /customer/me/orders/{id}`, `ord_…` or number; another customer's order is NOT_FOUND), `order.get_by_token` (`GET /orders/by-token/{token}?email=`; without the matching email the email shows as `g***@domain` and addresses as initials, city and country only, `full_details: false`), `order.cancel_mine` (`POST /orders/cancel` with the customer token and `id`, or `token` + `email`). The StorefrontOrder shape is lean: id, number, status label, dates, currency, `customer_locale` (the order language, added for the F30 hosted order page), email, addresses, lines (names, SKU, quantities, gross unit and total price), totals, payment (charge and refund status, charged, refunded, amount due, method summary, due date), delivery type and method name, shipment status, `available_actions {cancel, cancel_until}`. Added for the order confirmation (25. 12. 2026): `discounts` (the order-level discounts by name, source and amount, each once: promotions, codes, loyalty points; line offers and catalogue sales are already in the line prices, shipping discounts in the shipping price) `order_discount_allocated` on each line (its `total_price` is after its share of the order discounts, so the line before them is the sum), and `payment.gift_card_tender` / `payment.store_credit_tender`, so the shop and the hosted order page can show what was paid how and what is left (`amount_due`, e.g. cash on delivery). The order names its channel (`channel_id`) and each line its picture (`thumbnail_asset_id`, read with F09 `media.assets`), for the hosted order page (F30 §8.6).
- Self-cancellation: allowed while the order is `unconfirmed`/`unfulfilled`, the channel sets `customer_cancel_window_minutes` (null = not offered → CANNOT_CANCEL) and `placed_at + window` has not passed (CANCEL_WINDOW_CLOSED). It runs the admin full cancellation with `reason = customer_request`, `refund = auto`, `notify_customer = true`; a fulfillment in progress answers CANNOT_CANCEL.
- `order.list_mine` is F14's `customer.orders_list` for now. Not yet: customer-visible timeline, fulfillments with tracking, refunds summary, download links, `reorder`, `pay` (F15 reorder). Invoices and `order.invoice_download` are built, see the F18.13 rest note in §16. The returns self-service operations are built, see the F18.16 returns note in §16.

### 9.12 MCP specifics
- All admin ops exposed; destructive annotations: `order_cancel`, `order_cancel_lines`, `order_refund_create`/`execute`, `draft_order_delete`, `fulfillment_cancel`, `order_invoice_void`, `order_bulk_action` (cancel/capture), `order_anonymize`.
- Composite tools:
  - `order_summarize` — `{id}` → natural-language summary of state, open actions, timeline highlights.
  - `order_bulk_fulfill` — wraps §9.5 with mandatory `dry_run` first (same input hash within 10 min).
  - `order_find` — free-text → filter object (uses §9.2.1) with explanation.
  - `refund_preview_and_execute` — calculate → returns preview; second call with `confirm_token` executes (prevents unreviewed refunds).
  - `return_triage` — list `requested` returns with eligibility & suggested decision (policy-based), executes approvals only with explicit ids.

---

## 10. Events

### 10.1 Emitted (payload `data` = OrderOutput snapshot unless noted; `*.updated` carries `changes`)

| Event | Trigger | Notes | Consumers |
|---|---|---|---|
| `order.created` | any non-draft creation (checkout, draft completion, api, reissue, exchange) | `data.origin`, `data.lines`, attribution context | W A L N R F03 F11 F13 F14 F20 |
| `order.imported` | `order.import` | | W N |
| `order.confirmed` | auto/manual | | W A |
| `order.updated` | any change (status, addresses, edits, tags, metadata, customer link, payment status) | `changes` incl. `lines: [{line_id, field, old, new}]` for edits (F20/F22 contract) | W A L N |
| `order.edited` | edit commit | `{edit_id, operations summary, totals_before, totals_after, balance}` | W A L N |
| `order.paid` | charge_status first `full` | | W A L N F03 |
| `order.payment_link_sent` | link sent | `{url (only for internal consumers), amount, expires_at}` | A |
| `order.payment_reminder_due` | reminder job | `{reminder_index, payment_due_at, amount_due, payment_url}` | A (F19 sends) |
| `order.payment_overdue` | due passed with partial payment | | W A |
| `order.paid_after_expiry` | late payment | | W A |
| `order.expired` | expiry job | | W A N |
| `order.reactivated` | reactivate | | W |
| `order.cancelled` | full cancel | `{reason, note}` | W A L N F03 |
| `order.lines_cancelled` | partial cancel | `{lines: [{order_line_id, quantity, amount}]}` | W A L N |
| `order.risk_assessed` | risk job | `{level, score, signals, provider}` | W A |
| `order.hold_placed` / `order.hold_released` | | `{reason, note}` | W A |
| `order.note_added` / `order.note_updated` | notes | `{event_id, message (internal consumers only), is_customer_visible}` | W A |
| `order.fulfillment.created` | fulfillment created | fulfillment snapshot + order summary | W A |
| `order.fulfillment.approved` | approval | | W |
| `order.fulfillment.fulfilled` | entered fulfilled (stock deducted) | | W |
| `order.fulfillment.shipped` | mark shipped (manual/label/tracking) | `{source}` | W A |
| `order.fulfillment.ready_for_pickup` | C&C ready | `{pickup_code (internal consumers only), warehouse}` | W A |
| `order.fulfillment.delivered` | delivered (F17 tracking or manual) | `{source, delivered_at}` | W A F14 F20 |
| `order.fulfillment.cancelled` | cancel | `{restock, warehouse_id}` | W A |
| `order.fulfillment.tracking_updated` | set_tracking | | W A |
| `order.fulfilled` | status → fulfilled | | W A L |
| `order.return.requested` / `approved` / `rejected` / `in_transit` / `received` / `completed` / `cancelled` | return transitions | return snapshot (lines, reasons, resolutions) | W A (+ L for completed) |
| `order.refund.granted` / `order.refund.updated` / `order.refund.requested` / `order.refund.failed` / `order.refund.cancelled` | refund lifecycle | refund snapshot | W |
| `order.refunded` | refund succeeded | `{refund, is_full, amount, method, lines}` | W A L N F03 F07 F13 |
| `order.invoice.requested` / `issued` / `failed` / `sent` / `voided` | invoices | invoice snapshot (download URL for internal consumers) | W A |
| `order.anonymized` | PII anonymization | `{id}` | W |
| `order.deleted` | expired-order cleanup | `{id, number}` | W |
| `draft_order.created` / `updated` / `deleted` / `completed` / `payment_link_sent` | drafts | draft snapshot; `deleted` carries `{id, draft_number, reason: expired|deleted}` | W |
| `channel.order_settings_updated` | settings | | W |

Example `order.refunded`:

```json
{
  "type": "order.refunded", "subject": { "type": "order", "id": "ord_7Gm…" },
  "data": {
    "order_id": "ord_7Gm…", "number": "1042", "is_full": false,
    "refund": { "id": "rfd_…", "method": "original_payment", "amount": "66.67", "amount_net": "54.20", "tax_amount": "12.47",
                "currency": "PLN", "reason_code": "return", "return_id": "ret_…",
                "lines": [ { "order_line_id": "orl_…", "sku": "TSHIRT-BLK-M", "quantity": 2, "amount": "66.67", "amount_net": "54.20", "tax_amount": "12.47" } ],
                "shipping_amount": "0.00", "fees_amount": "0.00",
                "allocations": [ { "transaction_id": "txn_…", "amount": "66.67", "status": "succeeded" } ] },
    "totals": { "total_gross": "186.79", "total_refunded": "66.67" }
  }
}
```

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `payment.transaction.authorized/charged/failed/refunded/canceled` (+ refund events with `order_refund_id`) | F16 | `recompute_payment`; refund allocation status; timeline events; auto-confirm/auto-fulfill/allocate-on-payment |
| `payment.dispute.opened` | F16 | place hold (`payment_review`) if order not shipped; timeline |
| `stock.oversold`, `stock.backorder_covered`, `stock.preorder_shortage` | F10 | timeline events; line `quantity_backordered` cache refresh |
| `shipment.label.purchased/voided` | F17 | timeline `label_purchased/voided` (F17 also calls `fulfillment.set_tracking`) |
| `shipment.*` (tracking) | F17 | via internal calls `mark_shipped/mark_delivered/return.mark_*`; timeline `shipment_exception`, `shipment_returned_to_sender` |
| `customer.merged` | F14 | `order.reassign_customer` for source orders |
| `customer.deleted` (erasure) | F14 | `anonymize` orders of the customer (financial data kept) |
| `variant.deleted` | F07 | timeline `line_variant_deleted` on open orders containing it (no data change) |
| `message.sent` (transactional order templates) | F19 | timeline `email_sent` {template_key, message_id} |
| `gift_card.issued` (source_order_id) | F13 | timeline `gift_cards_issued` |
| `app.deleted` | F04 | invoice provider app removed → settings `invoice_provider = none` + warning |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `orders:read` | View orders, timeline, fulfillments, invoices, labels | Store admin, Order manager, Customer support, Read-only |
| `orders:write` | Notes, tags, metadata, confirm, holds (place), payment links, invoices, resend | Store admin, Order manager, Customer support |
| `orders:edit` | Edit sessions, address changes | Store admin, Order manager, Customer support |
| `orders:edit_override` | Edit outside edit window | Store admin |
| `orders:cancel` | Cancel orders / lines | Store admin, Order manager, Customer support |
| `orders:fulfill` | Create/approve/cancel fulfillments, tracking, pickup confirmation, reallocate stock | Store admin, Order manager |
| `orders:refund` | Calculate/create/execute refunds, credit notes | Store admin, Order manager |
| `orders:release_hold` | Release holds (esp. risk) | Store admin |
| `orders:settings` | Channel order settings | Store admin |
| `orders:manage_notes` | Edit/delete others' notes | Store admin |
| `draft_orders:read` / `draft_orders:write` / `draft_orders:delete` | Drafts | Store admin, Order manager, Customer support |
| `draft_orders:complete` | Complete drafts, send payment links/invoices | Store admin, Order manager, Customer support |
| `draft_orders:override_price` | Custom line/shipping prices | Store admin, Order manager |
| `returns:read` | View returns | Store admin, Order manager, Customer support, Read-only |
| `returns:write` | Create/update returns, labels, complete | Store admin, Order manager, Customer support |
| `returns:approve` | Approve/reject returns | Store admin, Order manager, Customer support |
| `returns:receive` | Receive & inspect | Store admin, Order manager |
| `returns:override_policy` | Ignore window/non-returnable rules | Store admin |
| `returns:settings` | Return reasons | Store admin |

Cross-module: `payments:capture` (F16) for capture/mark-as-paid/void; `discounts:apply_manual` (F13) for manual discounts; `store_credit:write`, `gift_cards:write` (F13) for those refund methods; `shipping:labels` (F17). Channel-restricted roles see/act only on orders of permitted channels (list filter enforced server-side; direct access → `NOT_FOUND`).

---

## 12. Dashboard UI

Navigation (F25): **Orders** section with sub-items *All orders* (default), *Drafts*, *Returns*, *Shipments* (F17 §12.10), *Abandoned checkouts* (F15). Settings: **Settings → Channels → {channel} → Orders** tab; **Settings → Return reasons**; **Settings → Invoices** (provider shortcut to channel settings & F24 connectors).

### 12.1 Orders list — `Orders`

**Header:** title "Orders", primary **Create order** (→ new draft), secondary **Export** (F23), **Import** (F23 order import), saved-view tabs (F25 `saved_view`): *All*, *Unfulfilled*, *Unpaid*, *To capture* (authorized not charged), *On hold*, *Returns in progress*, user-defined.

**Table columns** (configurable, persisted in saved view):
| Column | Content |
|---|---|
| ☐ | Selection |
| Number | `#1042` link; badges: *Test* (gray), *Draft source*, *Exchange* / *Reissue* (link to original), 🏷 tags (first 2) |
| Date | placed_at (relative + tooltip absolute in store tz) |
| Customer | Name + email (guest badge); click → customer drawer (F14) |
| Channel | chip (color from F05) |
| Payment | charge status badge (Unpaid gray, Partially paid amber, Paid green, Overcharged red) + authorize badge if relevant ("Authorized") + refund badge (Partially refunded / Refunded) |
| Fulfillment | status badge (Unconfirmed, Unfulfilled, Partially fulfilled, Fulfilled, Partially returned, Returned, Cancelled, Expired) |
| Delivery | icon by type + method name; shipment status ("In transit", "Delivered", "Ready for pickup") |
| Items | count |
| Total | gross total in currency |
| Risk | dot (low green / medium amber / high red) + hold lock icon |
| Promised by | promised max date; red if late |
| Warehouse(s) | of fulfillments/allocations |

**Filters** (filter bar with chips + "More filters" drawer): all keys of §9.2.1; quick chips: Unpaid, Unfulfilled, On hold, High risk, Late, Has return, Tag.
**Search:** single box (number, email, name, phone, SKU, tracking, external ref); "#1042" jumps directly to the order.
**Sort:** Number, Date (default desc), Customer, Total, Status, Updated.
**Bulk actions** (selection ≤ 100; "Select all matching" → F23 bulk op): Confirm, Fulfill (opens bulk fulfill modal with dry-run summary), Buy labels (F17), Print picking list, Print packing slips, Capture payment, Mark as paid, Request invoices, Send invoices, Add/remove tags, Place/release hold, Cancel (modal with reason & refund option; shows count of orders that can't be cancelled and why), Export selected.
**Empty states:** no orders ever → "Your orders will appear here. Create a draft order or connect a storefront." CTA **Create order**, link to Storefront API docs; no results → "No orders match these filters" + Clear filters.
**Row hover actions:** Open, Open in new tab, Copy number, Print packing slip (if fulfilled).
**Keyboard:** `j/k` move, `Enter` open, `x` select, `/` focus search, `f` fulfill selected.

### 12.2 Order detail — `Orders › #1042`

**Header bar:** `#1042` + status badges (fulfillment, payment, refund, hold, risk), placed date, channel chip, origin chip (Checkout/Draft/API/Import/Exchange of #1001). Primary actions computed from `available_actions`: **Fulfill** (or **Approve fulfillment** / **Mark ready for pickup**), **Capture** (if authorized), **Refund**, **Return**; overflow menu: Edit order, Cancel items, Cancel order, Duplicate as draft, Reissue/Reship, Print (packing slip / order summary), Resend confirmation, Send payment link, Request invoice, Place hold / Release hold, Regenerate customer link, Copy order link (storefront `order_status` URL), View in storefront, Delete (expired only).

**Banners** (top, stacked): On hold (reason, note, who/when, **Release hold** button), Unpaid with due date ("Payment due in 2 days — 2 reminders sent", **Send payment link**), Overcharged ("Customer paid 20.00 PLN more — Refund difference"), Oversold/backordered lines ("2 items are backordered at Warsaw DC"), Edit session open by another user ("Anna is editing this order"), Late delivery ("Promised by 5 Dec — not delivered"), Test order.

**Main column:**

1. **Unfulfilled card(s)** — grouped by allocated warehouse ("Unfulfilled · Warsaw DC · 2 items"):
   - Line rows: thumbnail, product name (link to product), variant name, SKU (copy), attribute chips, preorder/backorder badges ("Backordered 1", "Preorder — ships ~15 Jan"), gift line badge, bundle parent with expandable components, quantity to fulfill × unit price (with strikethrough undiscounted price and discount reason tooltip), line total.
   - Footer actions: **Fulfill items** (opens §12.3 preselected with this warehouse), "Change warehouse" (reallocate modal: per line from/to warehouse with availability).
2. **Fulfillment cards** (one per fulfillment, newest first): title "Fulfilled #1042-1" with status badge (Awaiting approval, Pending, Fulfilled, Shipped, Ready for pickup, Delivered, Cancelled), warehouse, date; lines with quantities (and returned qty); tracking block (carrier logo, number with copy, link, latest tracking status + "View timeline" drawer from F17), label block (label cost, Print, Void); actions: Approve, Confirm packed, Add/Edit tracking (modal: carrier select from F17 carriers or "Other", number, URL, notify customer checkbox), Buy label (F17 dialog §F17 12.8), Mark as shipped, Mark ready for pickup, Mark delivered / Confirm pickup (modal with pickup code input, picked-up-by name), Print packing slip, Cancel fulfillment (modal: restock toggle + warehouse select; force option for shipped with warning).
3. **Cancelled items card** (if any): lines with cancelled quantities and timestamps.
4. **Returns cards** (per return): number, status badge, lines with reason/condition/restock decision/resolution, label/tracking, actions per status (Approve, Reject, Issue label, Receive items, Complete, Cancel) — opens §12.5 screens.
5. **Payment card** — "Payment summary":
   - Rows: Subtotal (undiscounted strikethrough when discounted), Discounts (each AppliedDiscount: name, code, "Explain" → F13 trace drawer), Shipping (method name, price; free-by-threshold note), Taxes (per rate breakdown expandable: "VAT 23 %: 34.93"), **Total**, Gift cards (−), Store credit (−), **Paid by customer** (charged), **Authorized** (pending capture), **Refunded** (−), **Balance / Amount due** (or overpaid).
   - Transactions list (F16 component): per transaction: method details (Visa •4242, BLIK, Bank transfer), PSP name, reference (copy, external link), amounts (authorized/charged/refunded/pending), status, events expandable timeline; actions per `available_actions` (Capture, Void, Refund — refund opens §12.4 with that transaction preselected).
   - Card actions: **Capture** (amount input, default remaining authorized up to amount due), **Mark as paid** (modal: amount, reference, note; only if allowed), **Send payment link** (amount, expiry), **Refund**.
6. **Timeline card** — comment composer at top: textarea (markdown-lite toolbar), toggle "Visible to customer" (+ "Notify customer by email" checkbox when visible), @mention autocomplete of staff, **Add note**. Event list (reverse chronological, grouped by day): icon per group (payment, fulfillment, return, refund, edit, note, email, risk, system), message (rendered from type + data, e.g. "Refund of 66.67 PLN to Visa •4242 succeeded"), actor avatar/name ("System", app name), time; notes editable by author 24 h (edit/delete icons); filter chips (All, Notes, Payments, Fulfillment, Returns, Emails, System); "Show raw data" toggle for staff with `developer_logs`.

**Right sidebar:**
- **Customer card:** name (link to F14 customer), email (copy, mailto), phone, "N orders · LTV" (F14 stats), customer groups chips, guest badge ("Guest — invite to create account" action → F14), notes count; actions: Change customer (edit op), View customer's other orders.
- **Contact & addresses:** Shipping address (formatted per F05 country format; map link; "Edit" → edit op; validation status badge), Billing address ("Same as shipping" when equal; VAT ID), Copy address.
- **Delivery card:** method name & type icon, carrier/service, pickup point (name, ID, address, map) or collection warehouse, promised delivery range ("Arrives 4–5 Dec"), weight, "Change delivery" (edit op).
- **Customer note** (from checkout), highlighted.
- **Risk card:** level, score, signals list with severity icons, provider, "Re-run assessment", hold controls.
- **Invoices card:** list (number, kind, status, issued date, provider icon); actions per invoice: Download, Send (with email input), Void, Retry (failed); **Request invoice** / **Upload invoice**; credit notes nested under invoice.
- **Tags card:** tag input with autocomplete from existing tags.
- **Metadata card:** public/private key-value editor (F25 component).
- **Channel/attribution card:** channel, origin, checkout link (F15), attribution (F19 `conversion_attribution`: "Abandoned cart email #2"), referrer/UTM from checkout metadata.

**Responsive:** sidebar collapses below main column < 1 024 px. **Real-time:** detail subscribes to order changes (F04 live updates); stale version on mutation → "This order was updated. Reload to see changes" with diff summary.

### 12.3 Fulfill dialog / page — `Orders › #1042 › Fulfill`

Full-page (or large modal) layout:
- **Header:** order number, delivery method & address/pickup point summary, payment status warning if not paid ("Order isn't paid — fulfilling is allowed by channel settings" or blocking error "Order must be paid before fulfillment").
- **Warehouse sections:** one section per warehouse with allocations (default) + "Add warehouse" to split; each section: warehouse select (with "allocated here" tag), lines table: product (thumb, name, SKU, bin location), Ordered, Already fulfilled, To fulfill (qty stepper, max = remaining; default = allocated qty in this warehouse), Available in warehouse (live from F10; red when insufficient), status icons (preorder blocked, backordered).
- Bundle lines: parent row with components; quantities locked proportionally unless "Fulfill components separately" toggled (requires permission).
- **Options:** "Allow exceeding stock" checkbox (only when shortage; explains consequence: on hand goes negative), "Send shipping notification to customer" (default on), Tracking number & carrier (optional), "Buy shipping label" toggle → expands F17 label panel (packages, service quotes) inline, "Mark as shipped" toggle (auto on when label/tracking given per setting).
- **Footer:** summary "Fulfilling 3 items from 1 warehouse"; **Fulfill** (primary) — with approval enabled label reads **Create fulfillment (requires approval)**.
- **Validation messages:** "Quantity exceeds remaining (max 2)", "Not enough stock in Warsaw DC (1 available)", "This item is on preorder until 15 Jan", "Order is on hold: Risk review".
- Result: success toast "Fulfillment #1042-2 created" + label print prompt; errors inline per line.

**Bulk fulfill modal** (from list): strategy (Use allocated warehouses / Single warehouse select), "Only orders that can be fully fulfilled" toggle, Buy labels with method defaults toggle, notify customers toggle → **Preview** (table: order, lines fulfillable, skipped reason, estimated label cost) → **Fulfill N orders** → progress (F23) with per-order results and **Print all labels / packing slips**.

### 12.4 Refund dialog — `Orders › #1042 › Refund`

Full-page form with live calculation (`order_refund.calculate` on each change, debounced 300 ms). v1 (F18.9) ships it as a large dialog on the order detail (Payment card → **Refund**) with lines, shipping, additional amount, method, split (latest first / proportional), reason code + text, visibility and notify toggles, and the summary; per-line reasons, fee rows, manual per-transaction split, gift card recipient and the confirmation threshold come with the full page. Refunds are listed in the Payment card with Execute (granted), Retry / Refund manually (failed) and Cancel.
- **Lines section:** table of refundable lines: product, unit price paid (effective after discounts: total/qty), Fulfilled, Returned, Already refunded, **Quantity to refund** (stepper, max refundable), **Amount** (auto from §8.12.1; editable → marks "manually adjusted", reset link), per-line reason (optional). Warning chip "Not returned" when refunding fulfilled units not returned. Unfulfilled units are not refundable here (note: "To refund unfulfilled items, cancel them" with link to Cancel items).
- **Shipping:** checkbox "Refund shipping" + amount input (max remaining shipping refundable; "Shipping already refunded" disabled state).
- **Fees:** restocking fee / return shipping fee rows (when from a return), each with "Waive" toggle.
- **Adjustment:** "Additional amount" (+/−) with reason (goodwill).
- **Refund method:** radio: *Original payment* (shows instruments: transactions with refundable amounts and split mode select: Latest payment first / Proportional / Manual — manual shows per-transaction amount inputs), *Store credit* (requires customer; shows bonus "+10 % bonus: 6.67 PLN"), *Gift card* (re-credit original card(s) or issue new card; recipient email), *Manual / offline* (reference input, e.g., bank transfer title).
- **Reason:** reason code select (Return, Cancellation, Goodwill, Shipping delay, Damaged, Price adjustment, Duplicate charge, Fraud, Other) + free-text reason; "Show reason to customer" toggle; "Notify customer" toggle.
- **Summary panel (sticky right):** Lines total, Shipping, Fees, Adjustment, **Refund total**, of which tax (per rate), Remaining refundable after this refund, per-instrument allocation preview with availability ("Visa •4242: 66.67 of 186.79 available"), credit note note ("A credit note KOR/1/12/2026 will be issued").
- **Validation:** "Refund exceeds available amount (max 120.12 PLN)", "Shipping was already refunded", "Store credit requires a customer account", "Enter a reason".
- **Actions:** **Refund 66.67 PLN** (primary; confirmation modal for amounts ≥ store-configurable threshold, default 1 000 in currency), **Save as granted refund** (no execution; for approval by another user), Cancel.
- After submit: progress state per allocation (Pending at PSP → Succeeded/Failed); failed shows retry/reroute options.

### 12.5 Return screens

**Returns list — `Orders › Returns`:** columns Number (`R-0007`), Order (#), Customer, Status badge, Items (count), Reasons (chips), Resolution (Refund / Store credit / Exchange / Mixed), Value, Method (label/code/in store/keep), Tracking status (F17), Requested, Age (days since requested; red when > SLA 7 days). Filters: status, reason, resolution, warehouse, channel, date, has label, overdue. Bulk: Approve (eligible ones), Issue labels, Export. Empty: "No returns yet. Customers can request returns from their account if enabled in channel settings."

**Create return (staff) — from order "Return" action:** step 1 select items: eligible lines with returnable qty (ineligible greyed with reason tooltip: "Return window ended 3 Nov", "Gift cards can't be returned"), qty stepper, reason select (+ comment, photos upload), resolution per line (Refund / Store credit / Exchange → variant picker of same product with stock indicator, qty). Step 2 logistics: return method (Return label / Paperless code / Customer ships / In store / Keep item), return warehouse, carrier/service for label (defaults from settings), fees preview (restocking, return shipping) with waive toggles, "Approve immediately" checkbox, notify customer. **Create return**.

**Return detail — `Orders › Returns › R-0007`:** header (status, order link, customer, requested date, deadline); timeline (shared with order timeline filtered to return events); lines table (requested/approved/received qty, reason + comment, photos gallery lightbox, condition, restock decision, resolution); label/tracking panel; resolution preview panel (`return.preview_resolution`: refund amounts by method, store credit incl. bonus, exchange order summary with price difference); actions by status:
- *requested:* **Approve** (modal: per line approved qty, return method, warehouse, fee waivers), **Reject** (modal: reason text shown to customer, required).
- *approved / in_transit:* **Issue label** (F17 dialog in return mode), **Receive items**, Cancel return.
- **Receive items screen:** scan input (barcode/SKU) increments received qty; per line: received qty (≤ approved), condition select (Unopened, Like new, Used, Damaged, Defective, Wrong item, Missing parts, Not received), restock decision (Restock / Do not restock; default from reason), restock warehouse select, inspection note, photo upload; "Mark remaining as not received" checkbox; **Confirm receipt** (restocks immediately).
- *received:* **Complete return** → confirmation summarizing resolutions; executes refunds/store credit/exchange; shows results with links (refund, exchange order #1088).

**Exchange order view:** regular order detail with banner "Exchange for R-0007 from #1042 — exchange credit 129.00 PLN applied; customer pays 20.00 PLN difference (payment link sent)".

### 12.6 Draft order editor — `Orders › Drafts › D-17`

Layout mirrors order detail with editable cards:
- **Header:** `Draft D-17`, expiry ("Expires in 29 days"), channel select (locked after lines added unless removing all), actions: **Complete order** (primary; disabled with tooltip listing missing requirements), **Send payment link** (modal: mode radio *Create order now* / *Create order when paid*, expiry, message preview), **Send proforma/invoice**, Delete draft.
- **Products card:** **Add products** → variant picker modal (search by name/SKU/barcode, filters category/collection/brand, shows price in channel and availability per warehouse, multi-select with quantities); lines table: thumbnail, name/variant/SKU, availability indicator ("12 in stock" / "Backorder" / "Not available in channel"), quantity stepper (validates F07 quantity limits with warning only), unit price (shows listing/price-list price; pencil → **Override price** popover: new unit price, reason (required), "applies before automatic discounts are removed" note), discount column (automatic promotions applied; **Add line discount** popover: fixed/percentage, value, reason), line total, remove. Price freeze indicator ("Price as of 2 Dec 10:15 — Refresh").
- **Discounts card:** voucher code input with **Apply** (error text from F13 reason codes, e.g., "Minimum spend 200 PLN not reached"), applied vouchers & promotions list with Explain; **Add order discount** (manual: fixed/percentage, value, reason).
- **Customer card:** customer search (email/name) with "Create new customer" inline (F14 quick create: email, first/last name, phone) or "Guest (email only)"; when chosen, addresses autofill from defaults with selector of address book entries; checkboxes "Save addresses to customer".
- **Addresses card:** shipping/billing address forms (F05 country-aware form; "Same as shipping").
- **Delivery card:** options list from `draft_order.delivery_options` (radio list with prices, estimates; unavailable options collapsed with reasons), pickup point picker (F17 §12.9) when needed, shipping price override (reason), "No shipping required" toggle (permission-gated).
- **Summary card:** subtotal, discounts, shipping, taxes (or "Tax calculation failed — Retry" error state with message), total; customer note & internal note fields; locale select (order language); tags.
- Autosave each change (optimistic, per-field debounce), with save status indicator ("Saved · 2 s ago"); conflicts handled via version.
- Completion modal: "Complete order D-17?" shows stock warnings (with "Create anyway (backorder)" checkbox if permitted), notify customer checkbox → **Complete** → redirect to order `#1043`.

### 12.7 Edit order mode — `Orders › #1042 › Edit`

- Entered via **Edit order** (calls `edit_begin`); page shows a yellow "Editing order — changes are not saved until you commit" bar with **Discard** and **Review changes**.
- Same card layout as draft editor, restricted: fulfilled quantities locked (stepper min = fulfilled), removed lines shown struck-through, added lines highlighted green, changed quantities show old → new.
- Options: "Re-evaluate discounts" toggle (help: "Apply current promotions and re-check voucher conditions"), "Recalculate shipping" toggle.
- **Review changes** panel (`edit_preview`): diff table (lines added/removed/changed, addresses, delivery), totals before/after, tax changes, stock problems, **Balance**: "Customer owes 49.00 PLN" with collection method radio (Send payment link / Charge saved card •4242 / Increase authorization / Collect manually) or "Refund 30.00 PLN" with radio (Refund now to original payment / Create refund for review); notify customer checkbox; **Commit changes** (disabled with reason if blocking problems); `CONFLICT` → modal "Order changed since you started editing — review again".

### 12.8 Cancel dialogs

- **Cancel order:** reason select (required), note, refund option radio (Refund all payments now / Create refund for review / Don't refund (I'll handle it)), notify customer; summary of effects (stock released, vouchers released, gift cards credited, authorization voided); blocked state lists fulfillments to cancel first.
- **Cancel items:** lines with unfulfilled qty steppers, computed removed amounts per line (§8.8), refund option radio, notify; summary "Refund 33.33 PLN".

### 12.9 Channel order settings — `Settings › Channels › {channel} › Orders`

Sections with fields (§5.14), editors and help texts:
1. **Order confirmation:** Auto-confirm (switch), Only when paid/authorized (switch), Hold orders at risk level (select: Never / Medium and above / High).
2. **Fulfillment:** Require approval (switch), Use "pending" packing step (switch, help "For WMS integrations"), Allow fulfilling unpaid orders (switch), Capture payment on fulfillment (switch), Mark as shipped when a label is bought (switch), Auto-fulfill digital products / gift cards / services (switches).
3. **Payments & unpaid orders:** Allow "Mark as paid" (switch), Expire unpaid orders after (duration input or "Never"), Reminder schedule (chips: "1 day before", "3 days before" — editable list), Delete expired orders after (days).
4. **Draft orders:** Expire drafts after (days/never), Price freeze (hours), Count draft orders in voucher usage (switch).
5. **Order editing:** Edit window (duration/"Until fulfilled"), Allow edits after payment (switch), Collect additional payment via (select), Refund decreases (select).
6. **Customer self-service:** Customer can cancel within (duration/"Disabled").
7. **Returns:** Allow customer returns (switch), Return window (days) + counted from (Delivery/Fulfillment/Order date), Require approval (switch), Allowed resolutions (checkboxes), Return shipping paid by (Customer/Merchant/Depends on reason), Return shipping fee (money), Restocking fee (%), Return labels (None/Manual/Automatic) + carrier account & service selects (F17), Default return warehouse, Ship-back deadline (days), Non-returnable items (pickers: product types, categories, products, product tags; toggles gift cards/digital), Store credit bonus (%).
8. **Invoices:** Provider (None/Built-in/App/Integration) + app/connection select, Issue automatically (Never/When placed/When paid/When fulfilled), Email invoice automatically (switch), Credit notes on refund (Never/Automatic/Manual), Proforma for unpaid bank transfers (switch). Number formats link → F05 settings.
Validation messages inline (e.g., "Reminders must be earlier than the expiry time").

### 12.9a Orders & fulfillment overview — `Settings › Orders & fulfillment` (`/settings/orders`)

One page to compare and edit order policies across all channels (reference: Saleor Configuration › Orders & fulfillment, reviewed 2026-12-02). It edits the same per-channel rows as §12.9; nothing is stored twice.

1. **Per-channel order settings** (matrix, one row per channel with name + currency; sticky first column; horizontal scroll beyond 6 columns): Auto-confirm · Auto-fulfill gift cards · Allow unpaid orders · Delete expired orders (days) · Fulfillment approval · Allow fulfilling unpaid · Capture on fulfillment · Return window (days). Each header has a help tooltip; cells are inline checkboxes/number inputs; column menu **Apply to all channels**; row link **Open channel** → §12.9 (all sections). Column set configurable ("+ Columns" lists every boolean/number field of §5.14).
2. **Checkout stock reservation** (F10 `channel_inventory_settings`, per channel): Enabled for signed-in customers + minutes · Enabled for guests with email + minutes. Note: "Checkouts without an email never reserve stock."
3. **Checkout limits** (F15 `channel_checkout_settings.max_quantity_per_line`, per channel, with "Apply to all"): "Leave empty for no limit beyond the platform maximum (100 000). Variants can set lower limits."
4. **Return & refund reasons** → §12.10 (card with counts).
5. **Invoices** → §12.9 section 8 per channel (summary chips).

Single save bar for the whole page (one `channel_order_settings.bulk_update` + F10/F15 settings updates in one request batch; partial failures shown per cell). Permission: `orders:settings` (edit), `channels:read` (view). Restricted staff see only their channels.

**Implementation note (2026-12-24).** The settings are grouped by the moment they matter, with a help line each. *Return & refund reasons* is a tab next to the title, not a card.

### 12.10 Return & refund reasons — `Settings › Orders & fulfillment › Return & refund reasons`

Tabs **Return reasons** / **Refund reasons** / **All** (filter on `applies_to`). Refund reasons seed: `goodwill`, `shipping_delay`, `price_adjustment`, `damaged_no_return`, `duplicate_charge`, `other`.

Table: Name (translated badge), Code, Fault (Customer/Merchant/Carrier/Neutral), Requires comment, Requires photo, Default restock, Customer-selectable, Active, drag-sort. Drawer editor with fields of §5.9 and translations tab. Delete blocked if used → deactivate suggestion.

**Implementation note (2026-12-24).** A full-size table; the Return / Refund / All filter is in the bar above it.

### 12.11 Home widgets (provided to F25)
- *Orders to fulfill* (count by channel, oldest age), *Payments to capture*, *Unpaid orders due today*, *Returns to process* (requested + arrived not received), *Orders on hold*, *Late deliveries*, *Unclaimed pickups* (ready for pickup > hold days).

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | Checkout completion retried after timeout | Unique `(checkout_id)` → existing order returned; no duplicate allocations/discount commits (same tx). |
| E2 | Payment succeeds after the checkout's reservation expired and stock is gone | Order created; F10 allocates with backorder flag + `stock.oversold`; order banner; staff decides (wait/cancel+refund). |
| E3 | Async payment (bank transfer) completes after order expired | `order.paid_after_expiry`; charge status overcharged (basis 0); staff reactivates or refunds. |
| E4 | Edit commit while a fulfillment was created by WMS in between | Version mismatch → `CONFLICT`; preview must be regenerated. |
| E5 | Edit reduces total below already captured amount, PSP refund fails | Refund `failed`; order `amount_due` negative remains; banner "Refund failed — retry or choose another method". |
| E6 | Partial cancel on an order paid with gift card + card | Refund allocation: `latest_first` over transactions; gift card portion refundable via gift card method (staff choice); default proportional split configurable in dialog. |
| E7 | Full refund but items not returned | Allowed with warning; `quantity_refunded` increases; status unaffected (returns drive status). |
| E8 | Return for items of a fulfillment later cancelled | Not eligible (fulfillment cancelled ⇒ quantity_fulfilled reduced). |
| E9 | Return received with fewer items than approved | Staff marks rest "not received"; resolution amounts computed from received qty only. |
| E10 | Exchange variant out of stock at completion | Exchange order created with backorder flag (allocation shortage) or staff switches resolution to refund before completion. |
| E11 | Exchange to a more expensive variant, customer never pays difference | Exchange order stays unpaid; expiry rules apply (payment_due_at +7 d); on expiry exchange order expires and the exchange credit refund is converted to a refund to original payment via staff action prompt. |
| E12 | Invoice provider down | Invoice `failed` with retries; numbering not consumed for app/integration providers; internal provider never fails numbering (PDF retried). |
| E13 | Customer email changed via edit after invoice issued | Invoice keeps snapshot; new documents use new data. |
| E14 | Variant deleted after order | `variant_id` set NULL on purge; lines display snapshot; fulfillment of such lines still allowed (stock row by variant id retained until purge; after purge only manual "fulfill without stock" with `allow_stock_to_be_exceeded` on a warehouse with no stock row → F10 creates no movement for missing variant — logged). |
| E15 | Order with only digital items | `requires_shipping = false`, `delivery_type = none`, `shipment_status = not_applicable`; auto-fulfill on payment. |
| E16 | Zero-total order (100 % discount / fully tendered) | Charge basis 0 ⇒ `charge_status = full`, `order.paid` emitted at placement; refunds go to tenders only. |
| E17 | Chargeback opened after fulfillment | Hold placed only if not shipped; timeline entry; F16 dispute workflow. |
| E18 | Two staff refund the same line concurrently | Order row lock + caps recomputed inside transaction; second gets `AMOUNT_GREATER_THAN_AVAILABLE`. |
| E19 | Pickup never collected | Home widget after `pickup_hold_days`; staff cancels fulfillment with restock + cancels/refunds order lines. |
| E20 | Number format changed mid-year | New format applies to subsequent numbers; collision retry (§8.17). |
| E21 | Order imported with fulfillments and `stock_policy = skip` | No F10 calls; quantities set from import; status computed; `order.imported` only. |
| E22 | Tax app fails during edit | Preview shows `TAX_CALCULATION_FAILED`; commit blocked (fail-closed) unless edit has no price-affecting ops (address-only change in flat-rate country keeps prior taxes? no — taxes depend on address ⇒ blocked). |
| E23 | Return window anchor `delivered` but carrier never reported delivery | Fallback to `fulfilled_at + 7 days` as assumed delivery date (configurable later); staff can override policy. |
| E24 | Store credit refund chosen by guest | `STORE_CREDIT_REQUIRES_CUSTOMER`; UI offers "Create account for customer" (F14) first. |
| E25 | Customer self-cancels while staff is fulfilling | Cancel requires no fulfillments; whichever transaction commits first wins (row lock); loser gets `STATE_TRANSITION`/`CANNOT_CANCEL`. |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Latency | Order creation inside checkout completion (excluding PSP) p95 < 400 ms for ≤ 50 lines; order detail read p95 < 250 ms; list p95 < 300 ms for 1 M orders/env (indexes §5.1 + F22 admin search index for text search). |
| Throughput | 50 orders/s per environment sustained (flash sales) — bounded by F10 hot-row locks; number allocation single-row upsert per kind (≤ 1 ms). |
| Consistency | All order mutations are single DB transactions with outbox events; external calls (PSP refunds, labels, invoice apps) are executed after commit via jobs with idempotency keys and reconciled by events. |
| Limits | 1 000 lines/order; 100 fulfillments/order; 50 returns/order; 100 refunds/order; 200 timeline notes/order; bulk ops 100 sync (F23 beyond). |
| Retention | Orders, lines, refunds, invoices: retained indefinitely (min 10 years for tax law); PII anonymization per `order_pii_anonymize_after_days` (F05) and GDPR (F14); expired unpaid orders deleted per setting; `order_edit` rows purged 90 days after closing (summary stays in timeline). |
| Security | Channel-restricted access enforced in every query; `public_token` 128-bit entropy, rate-limited lookups (10/min/IP); invoice/label downloads via signed URLs (15 min); PII fields masked in UI for roles without `customers:read`; storefront never exposes cost, risk, private metadata, internal notes. |
| Auditability | Every mutation → `order_event` + F02 audit log; refunds and price overrides require reasons. |
| Observability | Metrics: orders created/min, completion failures by code, refund failure rate per PSP, edit conflicts, invoice failures, unpaid expiry counts. |

---

## 15. Acceptance criteria

- **AC-F18-01** Given a checkout completed twice concurrently, then exactly one `sales_order` exists for the checkout and both calls return its id.
- **AC-F18-02** Given channel `auto_confirm_orders = false`, when an order is placed, then status is `unconfirmed`, `order.created` is emitted and `order.confirmed` is not; after `order.confirm` status is `unfulfilled`.
- **AC-F18-03** Given an order total 186.79 fully charged by one transaction, then `charge_status = full`, `amount_due = 0`, `paid_at` set and `order.paid` emitted once.
- **AC-F18-04** Given an order paid 150.00 by gift card and 36.79 by card, then charge basis is 36.79 and charge status `full` after the card charge.
- **AC-F18-05** Given a line of 3 units with total 100.00, when refunding 1, then 1, then 1 unit, then amounts are 33.33, 33.34, 33.33 and Σ = 100.00 and Σ tax equals line tax.
- **AC-F18-06** Given shipping 13.99 already refunded, when refunding shipping again, then `SHIPPING_COSTS_ALREADY_GRANTED`.
- **AC-F18-07** Given refund amount exceeding Σ refundable of transactions, then `AMOUNT_GREATER_THAN_AVAILABLE` with `available`.
- **AC-F18-08** Given two transactions (100 and 50) and a refund of 120 with `latest_first`, then allocations are 50 (newer) + 70 and the refund becomes `succeeded` only after both PSP refunds succeed.
- **AC-F18-09** Given an unfulfilled line of 2 units (total 100.00) on a paid order, when cancelling 1 unit with refund `auto`, then the line total becomes 50.00, `quantity_cancelled = 1`, a refund of 50.00 with `is_cancellation` line is executed and `quantity_refunded` stays 0.
- **AC-F18-10** Given an order with a `fulfilled` fulfillment, when cancelling the order, then `ORDER_HAS_FULFILLMENTS`.
- **AC-F18-11** Given full cancellation of a paid order with a voucher and gift card tender, then allocations are released (F10), voucher redemption released per F13 settings, the gift card is credited back, card payment refunded, status `cancelled`, `order.cancelled` emitted.
- **AC-F18-12** Given `fulfillment_requires_approval = true`, when fulfilling, then the fulfillment is `waiting_for_approval`, no stock is deducted; after approval it is `fulfilled` and F10 recorded a `fulfillment` movement.
- **AC-F18-13** Given an unpaid order and `allow_unpaid_fulfillment = false`, when fulfilling, then `ORDER_NOT_PAID`.
- **AC-F18-14** Given an order on hold, when fulfilling or capturing, then `ORDER_ON_HOLD`; after release both succeed.
- **AC-F18-15** Given a paid order with a digital line and `auto_fulfill_digital = true`, then a fulfillment with `delivery_type = digital` is created and delivered, and F07 issued a download link.
- **AC-F18-16** Given a C&C order, when marked ready for pickup, then a 6-digit pickup code is generated and `order.fulfillment.ready_for_pickup` emitted; marking delivered with a wrong code returns `INVALID_PICKUP_CODE`.
- **AC-F18-17** Given F17 reports `delivered` for all parcels of fulfillment #1042-1, then the fulfillment is `delivered`, `order.fulfillment.delivered` emitted and the order `shipment_status` updated.
- **AC-F18-18** Given all units fulfilled, then status `fulfilled` and `order.fulfilled` emitted; when a return receives 1 of 3 units, status becomes `partially_returned`; after all units returned, `returned`.
- **AC-F18-19** Given return window 30 days from delivery and delivery 31 days ago, when a customer requests a return, then `RETURN_NOT_ALLOWED` with `reason = window_expired`.
- **AC-F18-20** Given `return_requires_approval = false`, when a customer requests a return, then it is immediately `approved` and (with `return_label_mode = auto`) a return label is requested from F17.
- **AC-F18-21** Given a received return line with `restock_decision = restock` into Warsaw DC, then F10 `return_restock` movement exists and `order_line.quantity_returned` increased.
- **AC-F18-22** Given a return completed with resolution `store_credit` and bonus 10 %, then F13 store credit of amount × 1.10 is credited and an `order_refund` of method `store_credit` with `store_credit_bonus_amount` exists.
- **AC-F18-23** Given an exchange of size M (129.00) for size L (149.00), when completing, then an exchange order is created with exchange credit 129.00 applied and a payment link for 20.00; the original order records a manual exchange-credit refund of 129.00.
- **AC-F18-24** Given an exchange to a cheaper variant (99.00), then the exchange order is fully covered and 30.00 is refunded on the original order.
- **AC-F18-25** Given a draft with an overridden line price without reason, then `PRICE_OVERRIDE_REASON_REQUIRED`.
- **AC-F18-26** Given a draft missing shipping address with shippable lines, when completing, then `DRAFT_INCOMPLETE` lists `shipping_address` and `delivery`.
- **AC-F18-27** Given a draft completed, then the order has `origin = draft`, a new order number, stock allocated and `draft_order.completed` + `order.created` emitted.
- **AC-F18-28** Given `draft_order.send_payment_link(mode = complete_on_payment)` and the customer pays, then the draft completes automatically into an order with charge status `full`.
- **AC-F18-29** Given an edit adding a 49.00 line to a fully paid order with `edit_additional_payment_mode = payment_link`, then after commit `amount_due = 49.00`, a payment link is sent and `order.updated` carries `changes.lines`.
- **AC-F18-30** Given an edit removing a 30.00 line with `edit_refund_mode = grant_only`, then a `granted` refund of the line's exact remaining share is created and not executed.
- **AC-F18-31** Given `edit_window_minutes = 60` and an order placed 2 h ago, when a user without `orders:edit_override` begins an edit, then `EDIT_NOT_ALLOWED {reason: window}`.
- **AC-F18-32** Given an edit session opened at version 7 and the order changed to version 8, when committing, then `CONFLICT`.
- **AC-F18-33** Given unpaid bank-transfer order with expiry 7 days and reminders at 1 and 3 days before, then reminders are emitted at day 4 and day 6 and the order expires at day 7 with stock released and `order.expired` emitted.
- **AC-F18-34** Given invoice provider internal and `auto_issue_invoice_on = order_paid`, when the order is paid, then an invoice with the next number from F05 format is issued and emailed; a subsequent succeeded refund creates a credit note correcting it.
- **AC-F18-35** Given risk assessment returns `high` and `hold_risk_level = high`, then the order is on hold with `hold_reason = risk_review` and auto-fulfillment of digital lines is deferred.
- **AC-F18-36** Given a channel-restricted user (channel PL), when requesting an order of channel DE by id, then `NOT_FOUND`.
- **AC-F18-37** Given a guest with the order token, when calling `order.get_by_token`, then the order is returned with masked addresses; with matching `email`, full addresses are returned.
- **AC-F18-38** Given `customer_cancel_window_minutes = 30`, when the customer cancels 10 minutes after placing an unfulfilled order, then it is cancelled with `cancel_reason = customer_request` and payments refunded/voided; at 31 minutes `CANCEL_WINDOW_CLOSED`.
- **AC-F18-39** Given number format `{channel_code}-{yyyy}-{seq:6}` scope channel reset yearly, then the first order of 2027 in channel PL gets `PL-2027-000001`.
- **AC-F18-40** Given a picking list for 3 orders at Warsaw DC grouped by bin, then rows are sorted by bin location and quantities summed per SKU with per-order breakdown.
- **AC-F18-41** Given any order mutation, then at least one `order_event` row is written in the same transaction (verified by test harness hook).
- **AC-F18-42** Given money invariants (BR-F18-03) and random edits/cancellations/refunds in property-based tests, then totals always reconcile exactly.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F18.1** Order core schema & read API | `sales_order`, `order_line`, `order_discount`, `order_event`, `channel_order_settings` (provider), `order_number_sequence` + allocation, `order.get/list/timeline`, notes, tags, metadata; orders list & detail (read-only cards, timeline, notes) | F05, F04, F02 | AC-36, AC-39, AC-41 |
| **F18.2** Creation from checkout | `create_order_from_checkout` snapshot contract, idempotency, initial status & confirmation, F10/F13/F14 calls, `order.created/confirmed` | F18.1, F15 (completion), F10.7, F13 commit, F14 resolve | AC-01, AC-02 |
| **F18.3** Payment aggregation | recompute_payment, charge/authorize statuses, capture/void/mark-as-paid/payment link ops (F16 contracts), payment card UI, `order.paid` | F18.2, F16 transactions | AC-03, AC-04 |
| **F18.4** Draft orders | draft CRUD, pricing via F15 engine (draft mode), overrides & manual discounts, vouchers, delivery options (F17), tax, completion, payment link modes, expiry, draft editor UI | F18.3, F15 engine, F13 engine, F17.3, F12 | AC-25–28 |
| **F18.5** Status engine & cancellation | recompute_status, full/partial cancel, releases, cancel dialogs | F18.3, F10.7, F13 release | AC-09–11 |
| **F18.6** Fulfillment core | fulfillments (approval, pending step, fulfilled), F10 deduction, tracking, shipped/delivered/ready-for-pickup, cancel with restock, packing slips, picking lists, fulfill dialog UI, bulk fulfill | F18.5, F10.7 | AC-12–14, AC-16, AC-18 (part), AC-40 |
| **F18.7** Auto-fulfillment & product kinds | digital (F07 links), gift cards (F13 issuance), services, bundles | F18.6, F07.11, F13 | AC-15 |
| **F18.8** F17 integration | label dialog hooks, tracking → shipped/delivered, Shipments list linking | F18.6, F17.10–11 | AC-17 |
| **F18.9** Refunds | calculation (§8.12), granted refunds, execution via F16 per transaction (split), store credit, gift card, manual, refund dialog UI, `order.refunded` | F18.3, F16 refunds, F13 store credit/gift cards | AC-05–08, AC-42 |
| **F18.10** Order editing | `order_edit` sessions, preview, commit, re-pricing rules, balance settlement, edit mode UI | F18.9, F18.4 engine reuse | AC-29–32 |
| **F18.11** Returns | `order_return(_line)`, `return_reason` (+translation), eligibility, staff & storefront flows, approval, labels (F17), receiving & restock, resolutions refund/store credit, return screens | F18.9, F18.6, F17.10, F10 restock | AC-18–22 |
| **F18.12** Exchanges | exchange orders, credit application, price difference handling | F18.11, F16 manual transaction | AC-23, AC-24 |
| **F18.13** Invoices & credit notes | `order_invoice`, internal renderer (PDF via F09), app extension `invoice.generate`, F24 connector contract, sending, auto rules | F18.9, F09, F04 sync | AC-34 |
| **F18.14** Unpaid orders & jobs | due dates, reminders, expiry, reactivation, draft expiry, expired-order cleanup | F18.5, F19 notifications | AC-33 |
| **F18.15** Risk & holds | built-in risk scoring, `order.assess_risk` extension, holds & effects | F18.3 | AC-35 |
| **F18.16** Storefront order API | list/get/by-token, self-cancel, invoices download, reorder, pay, returns self-service | F18.11, F18.13, F15 reorder | AC-37, AC-38 |
| **F18.17** Import & reissue | `order.import`, `order.create` (API), reissue/reship, anonymization & reassign | F18.6, F14 hooks, F23 | import E2E |
| **F18.18** Settings UI & home widgets | channel order settings page, return reasons page, widgets | F18.11, F18.13 | settings round-trip |

**Build notes (implementation)**

- **F18.2** (partial, built with F15.8): `OrderFromCheckout` (`apps/api/src/orders/from-checkout.ts`) implements F15's `CheckoutOrders` port in F15's completion transaction: `insertOrder` from F15's §8.8.2 snapshot (lines copied with their final totals — `OrderLineSnapshot.totalNet/totalGross` added so an allocated order discount keeps its remainders; since F11.14 a bundle's component lines are order lines too, with `bundle_parent_line_id` mapped from the checkout (`OrderLineSnapshot.parentCheckoutLineId`, parents before children) and `product_type_kind = bundle` on the parent; the parent's money is the sum of its children, so it is left out of the subtotals and `items_quantity`, and F10 `allocate` gets the parent link so only the children are allocated; the storefront order lines carry `bundle_parent_line_id` too), delivery type and shipping from the checkout delivery, F10 `allocate` of the checkout's reservations (`source: order_created`) or `hold_for_payment` (24 h) when the channel allocates on payment, and `order.created` (new `orderCreated` event). Since the F18.2 follow-up: the checkout's `checkout_discount` rows are copied to `order_discount` (checkout line ids mapped to order lines through `checkout_line_id`; a line discount of a line that is not an order line, i.e. a bundle component, becomes order scope without a line), the store credit F15 applied is the order's `store_credit_tender_amount` and lowers `charge_basis_amount`/`amount_due` from creation (F13.14 debits the account at commit), and `prices_entered_with_tax` comes from the channel's F12 tax configuration (`channelPricesEnteredWithTax` in `taxes/channel-tax.ts`; the line inference only for a channel without one). F13 `reserve` is safe to repeat for one checkout (payment start and completion; upserts per checkout, tested with a single-use code). Not yet: gift card tenders on the order (gift cards are deferred), F14 `resolve_for_order`, `customer_group_ids` (the checkout keeps no groups), idempotency record, `order.confirmed` on creation (auto-confirm records the timeline entry only).
- **F18.3** (built before F18.2): `recompute_payment` (§8.3) runs on F16's callback `order.on_payment_status_changed` (`OrderPaymentStatuses`, wired as F16 `statuses`) and after every F18 payment operation; F18 also answers F16 `PaymentTargets.order` (`OrderPaymentTargets`, `entitled` = charge basis). F16's §9.7 contracts are reached through the `OrderPayments` port bound to F16 `OrderPaymentService` (summary, capture oldest-authorization-first, `void_remaining`, `mark_as_paid`). Timeline payment entries are derived from changes of the cached charged/authorized amounts (`payment_charged`, `payment_authorized`, `payment_voided`, `payment_refunded`, `fully_paid`, `overcharged`). Auto-confirmation (§8.5) runs in the same recompute. `order.capture`/`order.void`/`order.mark_as_paid` return OrderOutput; mark as paid needs `payments:mark_as_paid`. Stubs: `refunded_to_original` was 0 until `order_refund` existed (now F18.9); `mark_as_paid` went through F16 `OrderPaymentService` until F16.6 (now `OfflinePayments.markOrderPaid`, see F18.5); `order.send_payment_link` is not built (F16 `payment.create_order_payment_link` does not exist yet).
- **F18.5**: `recompute_status` (§8.4, `orders/status.ts`) derives `status` and `shipment_status` after every quantity, confirmation or fulfillment change; auto-confirmation (§8.5) and `order.confirm` only set `confirmed_at` and let it derive the status (replaces F18.3's direct write). `order.cancel` / `order.cancel_lines` return OrderOutput (refund ids are on the `cancelled` timeline entry); `refund ≠ none` needs `orders:refund` (`PERMISSION_DENIED` otherwise); cancel reasons exclude `edit_removed_all`, which the status engine sets when no unit is left. Effects run in the operation's transaction through ports: F10 `deallocate` (allocation service), F13.10 `releaseOrder` (redemptions per `release_redemption_on_order_cancel`), F16.6 `OfflinePayments.cancelForOrder` (awaited cash on delivery / bank transfer, BR-F16-32), F16 `void_remaining`; captured money goes to the F18.9 `OrderRefunds.grant_cancellation_refund` port (real since F18.9). Since F13.12 `releaseOrder` also credits gift card tenders back to their cards (F13 §22); since F13.14 it also reverses the store credit tender to its lots (F13 §23). Partial void of an authorization is not offered by F16: a partial cancel voids only when nothing is left to authorize for. `order.mark_as_paid` goes through F16.6 `OfflinePayments.markOrderPaid` (F18.3's own path is removed). Events `order.cancelled`, `order.lines_cancelled` (`{order_id, number, currency, lines[{order_line_id, quantity, amount}]}`), `order.fulfilled`.
- **F18.6**: `order_fulfillment` / `order_fulfillment_line` (§5.5, §5.6; `order_event.fulfillment_id` now references the fulfillment). `order.fulfill` returns `{fulfillments, order}`; `confirm_order = true` fulfils an unconfirmed order (BR-F18-39); each `fulfillments[]` group (or `warehouse_id` + `lines`) becomes one fulfillment numbered `{order_number}-{seq}` from `next_fulfillment_seq`, its warehouse defaulting to the one holding most allocated units, then the collection point warehouse. Units of a fulfillment not yet fulfilled count in `quantity_in_pending_fulfillments`; entering `fulfilled` moves them to `quantity_fulfilled` after F10 `deduct_for_fulfillment` (tracked flag from F07 `track_inventory`). The payment condition is `charge_status = full`, `authorize_status = full`, `allow_unpaid_fulfillment` or a zero charge basis; per-line free lines are not checked separately. Capture on fulfillment (BR-F18-48) captures each line's share of its total plus shipping on the first fulfilled fulfillment, capped by what is authorized. `fulfillment.cancel` restocks (`fulfillment_cancel`, default the fulfillment warehouse) and allocates the units again through F10 `allocate` with `extra`; `order.cancel` cancels fulfillments still waiting for approval or pending and refuses with ORDER_HAS_FULFILLMENTS while one is deducted. The pickup code is returned only by `mark_ready_for_pickup`; resources show `pickup_code_hint` (`****12`); a wrong or missing code on a pickup is INVALID_PICKUP_CODE (no override permission yet). Bundle parents are refused (`INVALID {reason: bundle_parent}`); since F11.14 the shippable components of a bundle with `ship_together` are fulfilled in whole bundles or with all that is left (`BUNDLE_INCOMPLETE` with `bundle_line_id`, `order_line_id`, `required_quantity`; `allow_partial_bundle = true` skips it; automatic fulfillments are not checked), and the quantities of a parent line are the whole bundles its components make up (§8.4, computed when the order is read). `approve_now`, `buy_label`/F17, `parcels`, digital link issuance (F07), gift card issuance (F13) and automatic fulfillments (§8.10) are not built in this slice.
- **F18.9**: `order_refund` / `order_refund_line` (§5.11, §5.12, `orders/refunds.ts`) with `is_settlement`; operations `order_refund.calculate|create|update|execute|retry|cancel|record_manual` (§9.7) and events `order.refund.granted|updated|requested|failed|cancelled`, `order.refunded`. Calculation per §8.12.1–8.12.3; only fulfilled units refund by quantity (REFUND_UNFULFILLED_USE_CANCEL). A bundle parent line is refused (`INVALID {reason: bundle_parent}`): its money is on the components. `original_payment` goes through additive F16 `OrderPaymentService` methods (`refundable`, `refund` = `PaymentActions.request` with `granted_refund_id`, `refundExecutions`); manual (offline) transactions are not offered as refund instruments. F18 reconciles allocation status from F16's recorded refund results when F16 calls `OrderRefunds.executionUpdated` or the payment-status callback (pending while any part is pending, succeeded when the succeeded sum covers the amount, failed otherwise). Retry re-requests failed parts; reroute (`reroute_failed_to`) only when no part succeeded. `order_refund.update` changes the reason, visibility, notify and manual reference only (money changes = cancel + new refund). `require_refund_reason` requires the free-text `reason` for manual/goodwill refunds (`return_reason`/`reason_id` comes with F18.11). The F18.5 cancellation port is real now: a full cancel refunds captured money (non-settlement), a partial cancel creates a settlement refund with `is_cancellation` lines; what the payments cannot return is granted as a `manual` refund for staff. Store credit and gift card refunds go through the `OrderRefundCredits` port, bound since F13.14 to the discounts module (F13 §23); a refund to a new gift card answers SERVICE_UNAVAILABLE until F13.13; credit notes (F18.13), customer notifications (F19), F07 link revocation and F13 gift-card deactivation are not triggered yet.
- **F18.14**: `orders/unpaid.ts`, worker job `orders.unpaid` every minute (processed by the API, cross-env reason `order_unpaid_scan`): expiry, overdue alert, reminders, draft expiry and expired-order cleanup per §8.14, each order in its own savepoint, audit entries `order.expire`, `order.delete`, `draft_order.delete` (actor system). `payment_due_at` is set by `insertOrder` for snapshots marked `awaitingPayment` (BR-F18-72, deferred methods exempt); F18.2 passes it from checkout completion. Expiry deallocates (F10), releases redemptions and gift card tenders (F13 `releaseOrder` with `order_expired`), cancels awaited offline payments (F16.6) and records `expired` + `status_changed`. New column `sales_order.payment_overdue_at` (once-only `order.payment_overdue`). `recompute_payment` emits `order.paid_after_expiry` when the charged amount of an expired order grows and no longer emits `order.paid` for a cancelled or expired order (basis 0, §8.3). `order.reactivate` requires charged ≥ the charge basis the order has when open (ORDER_NOT_PAID), allocates the open units without oversell (`allocateLines` `strict`, INSUFFICIENT_STOCK), clears the due date and recomputes status and payment; the timeline entry is `status_changed {from: expired, reason: reactivated}`. Events `order.expired`, `order.reactivated`, `order.payment_overdue`, `order.paid_after_expiry`, `order.payment_reminder_due` (`payment_url` null), `order.deleted`, `draft_order.deleted`. Admin: unpaid / overdue / expired banner with Reactivate on the order detail. Stubs: customer messages (`order_payment_reminder`, `order_expired`) are F19.12's from these events; payment links (F16 `create_order_payment_link`) are not built, so reminders carry no URL and drafts never count a link as outstanding; reactivation does not re-commit F13 redemptions (the discount rows stay on the order as they were).
- **F18.7**: `orders/auto-fulfill.ts`. Automatic fulfillment (§8.10) runs in the worker job `orders.auto_fulfill` (every 15 s, processed by the API, cross-env reason `order_auto_fulfill_scan`). It scans orders paid in the last 7 days, not on hold, `unfulfilled` or `partially_fulfilled`, that still hold digital or service units to fulfil. A payment, a confirmation and a released hold (BR-F18-19) are all picked up without an event consumer. Digital lines are taken when `auto_fulfill_digital` is on and F07 reports the content's effective `automatic_fulfillment` (port `OrderDigitalLinks.automatic`); service lines when `auto_fulfill_services` is on. Each kind becomes one fulfillment with `source` `auto_digital` or `auto_service`. It skips the approval and pending steps, goes `fulfilled → delivered` (timeline `delivered` with `source: automatic`, `order.fulfillment.delivered`), and the digital one issues the F07 download links (BR-F18-44). Gift-card lines (BR-F18-45, `auto_gift_card`) wait for F13 issuing. Bundles need no step: their components are fulfilled as ordinary lines.
- **F18.11** (part 1): `orders/returns.ts`, schema `packages/db/src/schema/returns.ts` (public prefixes `rtl` for return lines, `rrs` for reasons, recorded in 02). Operations: `return_reason.list/create/update/delete`, `return.list/get/eligibility/create/approve/reject/mark_in_transit/receive/complete/cancel`, and events `order.return.requested/approved/rejected/in_transit/received/completed/cancelled` (data `{return, order}`). The §5.9 reasons are seeded on first use per environment. `return.create` (staff, `requested_by = staff`) checks BR-F18-50..52 per line. RETURN_NOT_ALLOWED carries `details.reason` (`order_cancelled`, `not_delivered`, `window_expired`, `non_returnable`, `quantity_exceeded`, and `returns_disabled` for the storefront) with `order_line_id` and `returnable_quantity`. The window anchor follows `return_window_anchor`. Units in open returns count against what can be returned. A bundle sold with `whole_bundle_only` comes back with every component (BR-F11-24, `BUNDLE_RETURN_INCOMPLETE` 422 with `bundle_line_id`, `order_line_id`, `required_quantity`), checked on creation and when fewer units are approved; `override_policy` skips the check on creation. Eligibility lines carry `whole_bundle_line_id`. `non_returnable_rules.product_type_kinds` defaults to `gift_card` and `digital`. The warehouse defaults to `default_return_warehouse_id`, else the first fulfillment's. Approval (on request when `return_requires_approval` is off, or with `approve_now`) sets the line values (§8.12.1 shares), `return_shipping_paid_by` (`by_reason`: merchant when any reason is merchant or carrier fault), the restocking fee on customer-fault lines, the shipping fee when the merchant issues the label, and the ship-by deadline. `waive_fees` clears the fees (`fees_waived`, a column the doc did not list). Receiving restocks through F10 (`return_restock`, timeline `return_items_restocked`) and moves `quantity_returned` on the order line and on its fulfillment lines, oldest shipment first; the order status follows §8.4. `return.complete` turns the `refund` lines into one `order_refund.create` (original payment, `reason_code = return`, fees deducted, idempotency key `return:<id>`, `order_refund.return_id` set). Part 2 is described below.
- **F18.11** (dashboard, part 1): §12.5 the **Returns** list (`/returns`, the sidebar item `returns`, `returns:read`) over `return.list` — columns Number, Order, Status, Method, Items, Value, Requested; status tabs; filters status, return method and requested date. For that `return.list` also takes the generic `filter` on `number`, `status`, `return_method` and `requested_at` (the typed inputs stay; returns carry no `external_reference`, so that universal filter matches nothing). The **return detail** (`/returns/{id}`) shows the lines (requested/approved/received/restocked, reason and comment, condition, resolution, value), the summary (method, items value, fees, tracking, refunds, exchange order link) and the comments, with the status actions: **Approve** (units per line, waive fees; `returns:approve`), **Reject** (reason shown to the customer, notify; `returns:approve`), **Mark as shipped back** (tracking, carrier; not for `keep_item`), **Receive items** (units, condition, restock decision per line, close remaining; `returns:receive`), **Complete return** (received, or approved `keep_item`; `returns:write` + `orders:refund`) and **Cancel return** (reason). The order's **Return items** action (`available_actions` `return`) opens the staff **Create return** dialog: per line the returnable units from `return.eligibility` (lines that cannot be returned greyed with the reason, the window end shown), reason, resolution (refund, store credit when the order has a customer, or none) and comment, the return method, a staff note and *Approve now*; it opens the new return.
- **F18.15**: `orders/risk.ts`. Assessment runs in the worker job `orders.risk` (every 15 s, processed by the API, cross-env reason `order_risk_scan`) over orders placed in the last day with `risk_provider IS NULL` (not drafts, not imports), so no `order.created` consumer is needed (BR-F18-18 ≤ 30 s). The channel risk app answers the new exclusive sync extension point `order.assess_risk` (declared in contracts, fail-open, 10 s; port `OrderRiskApps`, adapter `extensions/order-risk.ts`); otherwise the built-in v1 signals (`RISK_SIGNALS` in contracts, F26 labels `orders.risk_signal.<code>`): `velocity_email` 35 and `velocity_ip` 30 (> 3 orders in 1 h incl. this one), `disposable_email` 25 (fixed domain list), `first_order_high_value` 25 (no earlier order of the customer/email and total > p95 of the channel's last 90 days, needs ≥ 20 orders), `freight_forwarder` 25 (address keyword list), `po_box_high_value` 20; score = Σ weights capped at 100. `risk_provider` = `built_in` or `app:<app_id>`; stored signals carry `source` (`built_in`/`app`). Level ≥ `hold_risk_level` or an app recommendation `review`/`cancel` places hold `risk_review` (never auto-cancel). Operations `order.place_hold` (`POST /order/{id}/place-hold`, any hold reason, refused on held/cancelled/expired/returned orders) and `order.release_hold` (`orders:release_hold`; auto-confirmation resumes, §8.5); events `order.risk_assessed` (`{order_id, number, level, score, provider, recommendation, signals}`), `order.hold_placed`, `order.hold_released` (order snapshots with `hold`). Admin: On hold banner with Release hold, Put on hold dialog, risk card. Stubs: payment signals (AVS/CVC, 3DS, card fingerprint velocity) wait for F16 `method_details`; the IP-country check waits for F24 geo; F16 dispute → `payment_review` hold and auto-capture pause are not wired (F16 has no auto-capture or dispute events yet); auto-fulfill deferral of AC-F18-35 follows from the hold check once F18.7 exists.
- **F18.13**: `order_invoice` (§5.13, `orders/invoices.ts`, `invoice.handlers.ts`) with one column more, `attempts` (provider attempts); `order_refund.credit_note_id` and `order_event.invoice_id` stay plain uuids. Operations §9.7 `order_invoice.list|get|request|create_credit_note|upload|update|send|void|download` plus **`order_invoice.retry`** (POST `/order-invoice/{id}/retry`, a `failed` document); the order action `request_invoice` runs `order_invoice.request`. Events `order.invoice.requested|issued|failed|sent|voided` with the document as data; error codes `INVOICE_ALREADY_EXISTS` (409), `INVOICE_PROVIDER_NOT_CONFIGURED`, `NO_INVOICE_TO_CORRECT`, `INVOICE_NOT_ISSUED` (422). `channel_order_settings` also exposes and updates `invoice_app_id` (`app_…`) and `invoice_integration_connection_id` (`con_…`); provider `app`/`integration` requires its id. Providers: **internal** issues at once with the next `invoice` / `credit_note` number through `numbering.ts` (BR-F18-67/71; proformas use the `proforma` sequence with `PF/{seq}/{mm}/{yyyy}` until F05 adds a `proforma` format), `issued_on` in the store's time zone, `sale_date` = paid or placed date; the content snapshot (BR-F18-70) takes the seller from F05 through the in-process `invoiceSeller()` (`store-settings/internal.ts`) and lists bundle components instead of their parent; it carries `adjustment_amount` (credit notes: fees less the manual adjustment). **app**: the sync extension point `invoice.generate` (exclusive on `invoice_app_id`, 20 s) answers `issued` (number, `pdf_url` → `external_url`, `pdf_base64` → private F09 asset) or `pending` (the app completes it with `order_invoice.update`); a failure marks the document `failed`. **integration** is a port (`InvoiceProviders.createWithConnector`) that fails until F24. **manual_upload / external_url** through `order_invoice.upload`. Credit notes (BR-F18-69) mirror the refund lines and shipping with negative amounts and correct the latest issued invoice; `credit_note_on_refund = auto` creates them when a refund succeeds (§8.12.4). Automatic rules (§5.14): `auto_issue_invoice_on` fires on `order.created` (from checkout), the first full payment (`recompute_payment`) or the status reaching `fulfilled` (`recompute_status`); the internal provider issues in the same transaction, app and connector documents stay `requested` until `order_invoice.retry`. Sending records `sent_at/sent_to/sent_count` and emits `order.invoice.sent` (the e-mail is F19's). Not built yet: the internal PDF renderer (internal documents have no file: `download` → NOT_FOUND), the invoice retry job, the storefront invoice download (F18.16), and the order page Invoices card (§12.5; the order detail page is F18.1 and gets it with the order page work).
- **F18.13** (dashboard, part 1): §12.2 the order's **Invoices** card over `order_invoice.list` (`order_id`): invoices, proformas and credit notes with number, kind, status, issue date and gross total; credit notes are listed under the invoice they correct; a failed document shows its error. Actions come from each document's `available_actions` (Download opens the signed URL of `order_invoice.download`; Send with the email, the customer's by default; Void with a reason; Retry) and **Request invoice** from the order's `request_invoice`; all but Download need `orders:write`. The rest is in the F18.13 rest note.
- **F18.4** (No shipping required, BR-F18-23): `draft_order.set_delivery` with `option_id: null, no_shipping: true` (`draft_orders:override_price`) takes the delivery off a draft with shippable lines, because staff hand the goods over. The state is `draft_state.no_shipping` (`draft.no_shipping` in the output) and goes to F15.15 as `noShipping` of the document, so the draft and the order have `requires_shipping = false`, `delivery_type = none`, `shipment_status = not_applicable`, no shipping price, and neither a shipping address nor a delivery is missing. Edits keep it until a delivery is chosen. Its fulfillments keep their warehouse and have `delivery_type = none`; **Mark as delivered** works as usual. The Delivery card has the checkbox **No shipping required**.
- **F18.10** (delivery price): `set_delivery` with `price_override` needs a `reason` (INVALID_EDIT_OPERATION `REASON_REQUIRED`), kept in `delivery_snapshot` as on drafts. The edit's Delivery card has **Change delivery price** (`draft_orders:override_price`) for the current or the chosen option.
- **F18.13** (rest: files, retries, drafts, shopper; `orders/invoice-pdf.ts`, `invoice-files.ts`, `invoice-job.ts`, `invoice-messages.ts`): the **internal** provider renders its PDF (A4, Noto Sans, in the order's `customer_locale`; labels are F26 messages `storefront.invoice.*`) from the content snapshot and keeps it as a private F09 asset with a usage on the document. A PDF that could not be made leaves the document `issued` and counts an attempt; the worker job `orders.invoices` (every 15 s, processed by the API, cross-env reason `order_invoice_job_scan`) makes it later, waiting twice as long after each attempt. The same job hands `requested` app and integration documents over and retries `failed` ones after 1, 5 and 30 minutes (§8.16). `order_invoice.upload` and `update` accept private assets only (INVALID `not_private`); a new file is ASSET_NOT_DELIVERABLE until the media pipeline has checked it. `available_actions` adds `update` for `failed` documents and for `requested` ones of an app or integration. **`draft_order.send_invoice`** issues the document of a complete draft (nothing in `draft.missing`, otherwise DRAFT_INCOMPLETE) and sends it to the draft's email; a draft's documents are read with `draft_orders:read`. A draft that has a numbered `invoice` is neither deleted (CONFLICT `has_invoice`) nor expired: the number is part of the books; proformas do not hold it back. Storefront: StorefrontOrder carries `invoices` (issued, with a file; only with full details) and `order.invoice_download` signs the file; with the order token the matching email is required, because the document shows the whole address. The F19 notification `order.invoice_available` follows `order.invoice.sent` and goes to its `sent_to`: sending again sends again, and a document issued without sending mails nobody. The event carries `order {id, number, customer_locale}`.
- **F18.13** (dashboard, part 2): the Invoices card has **Add existing invoice** (kind, number, issue date, total, a private PDF from the media library or a web link) and, on a document an app or integration did not finish, **Enter manually** (`order_invoice.update`: number and file). A document of an app or integration says so. Download of a file still being checked says that it is not ready yet. The draft editor shows the same card with **Send proforma** (or invoice), disabled until the draft is complete.
- **F18.4** (draft orders): a draft is a `sales_order` in status `draft` (`orders/drafts.ts`, `draft.handlers.ts`, contracts `operations/order-draft.ts`, the 18 `draft_order.*` operations under `/draft-order`: the §9.5 rows plus `draft_order.get`; `send_payment_link` is not built; `send_invoice` came with the F18.13 rest). One column more, `sales_order.draft_state jsonb` (attached voucher codes with their states, the manual order discount, the chosen delivery `{option_id, method_id, price_override, reason}`, the warnings and the tax/delivery status of the last pricing); manual line discounts live on `order_line.unit_discount_*`. Every change prices the draft again through F15.15 (`DraftPricing` port) and replaces its `order_discount` rows. Delivery is chosen by the F17 option id from `draft_order.delivery_options` (pickup points are left out). Completion allocates a number (`order` kind), sets `unconfirmed`, redeems the discounts (`commitDiscounts`, `is_draft_order`), allocates stock (F10, `allow_oversell`; skipped when `allocate_on = payment`), records `placed_from_draft`, confirms (BR-F18-24) and emits `draft_order.completed`, `order.created`, `order.confirmed`. Expiry stays in `orders.unpaid` (main). Errors `DRAFT_INCOMPLETE`, `PRICE_OVERRIDE_REASON_REQUIRED`, `VARIANT_NOT_IN_CHANNEL`, `VOUCHER_NOT_APPLICABLE`; an unavailable option is F17 `OPTION_NO_LONGER_AVAILABLE`.
- **F18.4** (dashboard, part 1): §12.6 the **Draft orders** list (`/draft-orders`, `draft_orders:read`; draft number, created, customer, channel, total, expiry) and **New draft** (`/draft-orders/new`, `draft_orders:write`: choose the channel, then `draft_order.create` opens the editor). The **draft editor** (`/draft-orders/{id}`): Products (add a variant through the variant picker, quantity per line committed on blur or Enter, Remove, Refresh prices), Delivery (the `draft_order.delivery_options` once there are lines and a shipping address, asked again after every change; Free / Not available), Discounts (voucher codes with their state, Apply, Remove), Summary (subtotal, discounts, shipping, taxes, total, the tax error), the `draft.missing` list, Customer (email) and Addresses (shipping and billing in the shared address form, "Same as shipping"). Every change is one draft operation with `expected_version`; its answer replaces the draft, and CONFLICT reloads it. **Complete order** (`draft_orders:complete`; disabled while `missing` is not empty; notify customer, allow oversell) opens the new order; **Delete draft** (`draft_orders:delete`) confirms first. Part 2: per line **Change price** (staff unit price with a reason, *Back to the catalogue price*; `draft_orders:override_price`) and **Discount** / *Remove discount* (manual line discount, percentage up to 100 or an amount, with a reason; `discounts:apply_manual`), the line shows the staff price and the discount with their reasons; the Discounts card adds or removes the one manual order discount; the Delivery card has **Change delivery price** for the chosen option (`draft_orders:override_price`); the Customer card finds a customer account (`customer.list`, `customers:read`) and sets or removes it (`customer_id`). Part 3: the Customer card has **Create new customer** (a dialog over the draft: email, first and last name, phone; `customer.create`, `customers:write`), and a chosen customer brings their default addresses and phone to a draft that has none; the order phone is edited next to the email. The address dialog offers the customer's address book (`customer.address_list`) and *Save the addresses to the customer* (`save_addresses_to_customer`). An option with `requires_pickup_point` opens the F17 point picker and is chosen together with its point; `draft_order.set_delivery` and `draft_order.create` take `pickup_point_id`, and answer PICKUP_POINT_REQUIRED, PICKUP_POINT_INCOMPATIBLE or PHONE_REQUIRED (the phone is the one of the shipping address, else of the draft). The Details card holds the customer note, the tags and the order language (a new draft starts in the environment's default language). Staff notes are the order's own: `order.timeline`, `order.add_note`, `order.update_note` and `order.delete_note` reach a draft for callers with `draft_orders:read` / `draft_orders:write` as well, the notes stay on the order after completion, and no `order.note_*` event is emitted for a draft. The page says *Saving…* / *All changes saved*. Not built yet: the payment link and proforma actions (the link waits for F16) and the "No shipping required" toggle.

- **F18.10** (order edits): table `order_edit` (§5.16, with the staged `reevaluate_discounts` and `recompute_shipping`; one open edit per order by a partial unique index); `order_refund.edit_id` references it. Operations `order.edit_begin` (POST `/order/{id}/edit`), `order.edit_get`, `order.edit_stage` (`replace` swaps the staged list; `add_line` gets its `line_id` when staged), `order.edit_preview`, `order.edit_commit`, `order.edit_discard` (`orders/edits.ts`, `edit.handlers.ts`, contracts `operations/order-edit.ts`), event `order.edited`, errors EDIT_NOT_ALLOWED, EDIT_SESSION_EXISTS, INVALID_EDIT_OPERATION, EDIT_EXPIRED. The available action `edit` names `order.edit_begin` and is hidden on a `payment_review` hold. The preview prices the virtual order with F15.15 (surface `order_edit`): existing lines at the unit price the customer pays, added lines at the current price, order discounts rescaled as staff discounts unless `reevaluate_discounts`, shipping kept unless the delivery changes (`set_delivery` takes an F17 option id) or `recompute_shipping`; stock problems from F10 `checkLines` (in-process); the balance is the change of the §8.3 charge basis. Commit applies lines, discounts, totals, addresses and delivery, allocates added units (`source = edit`, `extra` units) and releases cancelled ones through the stock port, runs `recomputePayment`, and settles a negative balance as a settlement refund (`is_settlement`, `reason_code = order_edit`, `edit_id`; through `OrderRefunds.grantCancellationRefund` with `edit`), executed for `auto_refund`. Main's `is_settlement` already keeps such refunds out of `refunded_to_original`. Not built: payment links / stored-method charges for `collect` (the amount stays due), F13 redemption of edit discounts, and the dashboard edit page (deferred). A pickup-point order keeps its point through an edit; `set_delivery` takes `pickup_point_id`, and INVALID_EDIT_OPERATION `DELIVERY_OPTION_REQUIRED` carries the F17 `reason`. `order.edit_delivery_options` (POST `/order-edit/{edit_id}/delivery-options`) lists the F17 options for the order as edited; its `operations` replace the staged list for the answer only, so a new address and a delivery that reaches it can be chosen before both are staged. A committed change to or from collection at a store sets `collection_point_warehouse_id`, and the units the edit adds are allocated there. A draft order answers `order.edit_begin` with `NOT_FOUND`, not `EDIT_NOT_ALLOWED {reason: status}`: main's order lookups do not see drafts, which are edited through `draft_order.*`.
- **F18.10** (dashboard, part 1): §12.7 **Edit order** on the order (`available_actions` `edit`) calls `order.edit_begin` (an open edit, EDIT_SESSION_EXISTS, is resumed) and opens the edit mode at `/order-edits/{edit_id}` (`orders:edit`; its own route, so the order detail needs no nested outlet). The page keeps the staged changes on screen and stages the whole list again with `replace` after each change (quantity per line committed on blur or Enter, never below the locked units; Remove/Restore; added products through the variant picker; the switches Re-evaluate discounts and Recalculate shipping), so the preview always matches. The side panel shows the totals before and after, the balance and the stock problems; **Review changes** offers the settlement from the suggested balance action (collect: payment link or manually; refund: refund now or a refund for review), Notify customer, and *Commit even if stock is short* when there are stock problems; **Commit changes** and **Discard** return to the order. A closed edit shows a link back. Part 2: per line **Change price** stages `override_price` (`draft_orders:override_price`; the staged price and reason show on the line to everyone); the **Discounts** card removes an order discount (`remove_discount`, *Keep* undoes it) or stages one manual order discount (`add_manual_discount`, `discounts:apply_manual`); **Customer and addresses** stages a new email (`set_customer_email`) and shipping or billing address (`set_shipping_address` / `set_billing_address` in the country-aware form, *Undo*). These go in the same `replace` list after the line changes, and a resumed edit reads them back from `operations`. Part 3: the **Delivery** card lists `order.edit_delivery_options` for what is on the screen and stages `set_delivery` (with the pickup point where one is needed, *Undo* takes it back). Not built yet: a staff delivery price in the edit, charging a saved card or increasing the authorization.
- **F18.6** (dashboard, addition): the Fulfill dialog has a **Warehouse** select ("Where the stock is allocated" by default, `warehouses:read`); units without an allocation need it, and the dialog says so instead of the plain REQUIRED on `warehouse_id`.
- **F18.8** (F17 integration, verified): built from the F17 side (F17.10–11). The order page's fulfillment card shows the F17 label section (`FulfillmentLabels` from the shipping feature); F17 tracking drives fulfillments through F18's own operations in-process (`fulfillment.mark_shipped` on the first `in_transit`, `fulfillment.mark_delivered` when delivered, `shipping/tracking/ports.ts`), so `shipment_status` and the `order.fulfillment.*` events follow §8.4; `mark_shipped_on_label_purchase` (§5.14) is read by F17's label purchase. AC-F18-17 is tested in `apps/api/test/shipping-tracking.test.ts`.
- **F18.17**: `order.reassign_customer` (POST `/order/reassign-customer`, ≤ 100 orders, per-item results, `customer_changed` + `order.updated` with `changes.customer_id`) and `order.anonymize` (POST `/order/{id}/anonymize`, `customers:erase`; email `anon-<hash>@anonymized.invalid`, phone/IP/user agent cleared, addresses keep country, region, city, `vat_id` and two characters of the postal code, `note_added` texts redacted, timeline `metadata_updated`, event `order.anonymized`, idempotent) in `orders/privacy.handlers.ts`. `order.create` (POST `/order`, `orders:write` + `draft_orders:write`) takes the `draft_order.create` input (lines required) plus `allow_oversell` / `notify_customer`, prices it as a draft (§8.6) and completes it in the same transaction through the draft completion: `origin = api`, timeline `placed {origin, number}` instead of `placed_from_draft`, audit `order.create`, `order.created` (+ `order.confirmed`), no `draft_order.*` events, no draft timeline; an incomplete input fails with DRAFT_INCOMPLETE and leaves nothing. `prices_provided` and inline transactions are not built (staff prices go through `price_override`, payments through F16). `order.reissue` (POST `/order/{id}/reissue`) creates a draft with `origin = reissue`, `reissue_reason`, `original_order_id`, the order's customer, addresses and delivery option; each line is limited to the fulfilled units of its order line (INVALID `{reason: quantity_exceeded}`, `variant_deleted` without a variant); `charge = free` sets the line and delivery prices to 0, `full_price` the unit price the customer paid (delivery at the current rate); the reissue sets its own prices, so `draft_orders:override_price` is not asked. Timeline `draft_created_from_replace` on the draft and `reissued {new_order_id, reason}` on the original; the draft completes like any draft and keeps its origin. `order.import` (POST `/order/import`, `imports:run` + `orders:write`, `orders/import.handlers.ts`) imports up to 50 orders, each in its own savepoint with a per-item result (UNIQUE for a taken `number` or `external_reference`, NOT_FOUND for a channel or customer): lines are snapshots (`product_name`, `sku`, `unit_price_gross`, `tax_rate`, net computed half up), no discounts, `tax_calculation_strategy = none`, status from `cancelled` and `quantity_fulfilled`, payment figures from `paid_amount` (§8.3 statuses, no F16 transaction), `number` kept or allocated, timeline `imported {source, stock_policy}`, `order.imported`, and `order.created` only with `emit_created`. Not built yet: `stock_policy` `allocate` / `deduct` (only `skip`, E21), imported fulfillments, transactions, refunds, invoices and timeline events as rows of their own (the import keeps quantities and amounts only), and the dashboard Import button (F23).

- **F18.11** (part 2; `orders/return-resolution.ts`, `orders/return-deadlines.ts`): `return.preview_resolution` and `return.complete` share one plan, so the preview shows the amounts the completion makes. The preview counts the received units, else the approved, else the requested ones (`basis`), and lists what would stop the completion in `problems` (`nothing_to_refund`, `amount_not_available`, `customer_required`, `exchange_unavailable`, `not_refundable`) instead of failing. A resolution the fees use up entirely is not made, with refund lines only as well. `return.update_lines` changes the resolution, the exchange variant and quantity, and the restock decision of open returns; receiving uses the stored decision when none is sent. `return.list` keeps to the caller's channels. `return_reason.translate` writes one locale (empty texts remove it); reasons carry `translations` with `is_outdated`. The seeded reasons are named in the environment's default language (`bs`, `hr`, `sr`, else English) and carry the other languages as translations. What the payments cannot return (cash on delivery, a bank transfer) is a second refund of method `manual`, granted for staff to execute once they paid the customer, as for a cancellation (F18.9). `available_actions` offers `return` by the operation `return.create`. The job `orders.return_deadlines` (worker, every 15 minutes) emits `order.return.deadline_approaching` once, 3 days before the deadline, and cancels approved returns past it; returns in transit, partly received, or with `keep_item` are left alone, and a ship-by time of 3 days or less has no reminder. The notification is F19 `order.return_deadline`. Dashboard (§12.5): the list has the customer, reasons, resolution, tracking and age columns, the reason, resolution, warehouse, channel and overdue filters, bulk Approve (one call per return, refused ones are named) and Export (a CSV made in the browser, one row per line, at most 5 000 returns). The return page shows the preview, photos, dates and Change resolution; Approve takes the method and warehouse; Receive takes scanned SKUs, a warehouse and a note per line; Create return offers exchanges and photos; the reason editor has translations. **Not built:** return labels (`return.issue_label`, F17), `return.mark_arrived`, the tracking status column, photos added at receipt.
- **F18.11** (store credit resolution, AC-F18-22): `store_credit` is an executed resolution of `return.create` and the storefront `return.request`. A guest order cannot take it: STORE_CREDIT_REQUIRES_CUSTOMER on `lines.<i>.resolution` at the request (E24) and on `id` at completion. `return.complete` turns the store credit lines into one `order_refund` of method `store_credit` (`reason_code = return`, `return_id` set, idempotency key `return:<id>:store_credit`), granted and executed at once: the refund carries `store_credit_bonus_amount` from the channel's `store_credit_bonus_percent`, and F13 credits amount + bonus with source `return_resolution`. Completing a return with store credit lines needs `store_credit:write` as well (BR-F18-66, the same check as `order_refund.create`); without it nothing is completed. The fees go on the refund lines first, then on the store credit, then on the exchange credit (BR-F18-57); a resolution the fees use up entirely is not made.
- **F18.12** (exchanges, §8.13; `orders/exchanges.ts`, built into the F18.11 `orders/returns.ts`): `return.create` (and the storefront `return.request`) take `exchange_variant_id` (and `exchange_quantity`, default the returned quantity) on a line with `resolution = exchange`; `exchange` joins the executed resolutions. A missing variant is INVALID on `lines.<i>.exchange_variant_id`. BR-F18-51 is checked by pricing the variants: one of another product or not purchasable in the order's channel is RESOLUTION_NOT_ALLOWED `{reason: exchange_other_product | exchange_unavailable}`. The `Return` output gains `exchange_order_id` and per line `exchange_variant_id`, `exchange_quantity`, `exchange_order_line_id`. Pricing: F15.15 `calculate_document` with the document flag `promotions = false` (no F13 promotions, codes or staff discounts, no shipping discounts), the current channel price for the order's customer, the original order's delivery (`delivery_snapshot.option_id`, else its shipping method) at price 0, F12 taxes for the order's address. The credit is the returned value (§8.12.1) of the exchanged units less the fees left after the refund lines (the fees go on the refund first) — not a proportional share. `return.complete` creates the exchange order: `origin = reissue`, `reissue_reason = exchange`, `original_order_id`, `source_return_id`, customer, email, phone, locale and addresses copied, a new order number, staff-confirmed at once (status `unfulfilled`), lines and totals written with the draft helpers (`orderValues`, `writeLinePrices`), and the credit applied up to its total as the new column **`sales_order.exchange_credit_tender_amount`** — a tender in §8.3 like gift cards and store credit, because F16 has no `exchange_credit` transaction kind (`payment.mark_as_paid(kind = exchange_credit)` of §8.13 stays an F16 open item, §17 Q3). A difference left is due with `payment_due_at` = now + 7 days (the F18.14 unpaid job treats it as any unpaid order; the payment link waits for F16 order payment links); stock is allocated through F10 as for a staff order (`allow_oversell = false`; with `allocate_on = payment` only when the credit covers it). On the original order the credit used is a `manual` refund of the returned lines (`reason_code = return`, `manual_reference = exchange:<exchange order number>`, `return_id` set, executed at once: no money moves; the return lines get `refund_line_id`). A cheaper exchange refunds the unused credit as an adjustment-only `original_payment` refund up to what the payments can still refund; any rest is left as a granted `manual` refund for staff. Timeline `exchange_order_created` (customer-visible, with numbers, credit and difference) on both orders; the exchange order emits `order.created` and `order.confirmed`; the order output's payment gains `exchange_credit_tender`. Not built: `exchange_price_mode = original_unit_price` (no settings column), the E11 credit reversal when an unpaid exchange order expires, staff editing the exchange order before confirmation, shopper-chosen exchanges (F18.16 exchange options), F19 notifications.
- **F18.16** (returns self-service, §9.11; `orders/return-storefront.handlers.ts`, contracts `operations/order-return-storefront.ts`): `return.eligibility_mine`, `return.request_mine`, `return.list_mine`, `return.get_mine`, `return.cancel_mine` and `return.get_label`, for a signed-in shopper (their own orders, by `ord_…` id or number) or a guest with the order `token` (`request_mine` also needs the order `email`). Eligibility and request run the F18.11 staff steps in process with `requested_by = customer`: the storefront eligibility (`allow_customer_returns`, BR-F18-50..52) and customer-selectable reasons only; `cancel_mine` runs `return.cancel` with `reason = customer_request` (states `requested`, `approved`). The StorefrontReturn is lean: number, status, method, currency, item value and fees, comment, rejection reason, deadline, lines (product and variant name, quantities, reason code and name, resolution), dates, `label_available` and `available_actions` (`cancel`, `get_label`). Reasons come with their published `return_reason_translation` of the order's `customer_locale`. Shoppers choose `refund`, or `store_credit` when the channel allows it and the order has a customer (exchanges are not offered yet; anything else is RETURN_NOT_ALLOWED `resolution_not_allowed`). `return.get_label` finds the F17 return label through `shipment_label.list` (`return_id`, purchased, with a file or a return code) and signs the file through `shipment_label.download`; none is LABEL_NOT_AVAILABLE (404, new code). Shoppers cannot upload photos until F09 has storefront uploads: for a reason with `requires_photo` a comment is enough, and the eligibility answers `requires_comment` for it. Instructions text and QR payloads are not built.
- **F18.18** (dashboard; the operations `channel_order_settings.get|update` were built with F18.5): §12.9 the channel detail **Orders** tab (channel tab registry, `channels:read` to view, `orders:settings` to edit) with the §5.14 fields the update takes; Save sends only the changed fields with `expected_version` (`CONFLICT` offers a reload); reminders must be earlier than the expiry (checked inline). §12.9a **Settings › Orders & fulfillment** (`/settings/orders`): the channel matrix with "Apply to all channels", one Save that calls `channel_order_settings.update` once per changed channel (no `bulk_update`), and a Return & refund reasons card with the counts. §12.10 **Return & refund reasons** (`/settings/orders/reasons`, `returns:read`, edits with `returns:settings`): Return / Refund / All tabs, a drawer editor for the §5.9 fields (`return_reason.update` takes no `expected_version`), delete with confirmation (`DEPENDENCY` offers Deactivate). Not built: the §12.9a column picker, the F10/F15 sections of §12.9a, drag-sort, the fields that pick apps, carriers, warehouses or non-returnable rules, and the §12.11 home widgets (F25 has no widget catalog yet).

Parallelization: F18.1 → F18.2 → F18.3 → (F18.4 ∥ F18.5 ∥ F18.15) → F18.6 → (F18.7 ∥ F18.8 ∥ F18.9 ∥ F18.14) → (F18.10 ∥ F18.11 ∥ F18.13) → (F18.12 ∥ F18.16 ∥ F18.17 ∥ F18.18).

---

## 17. Open questions

1. **NEW tables:** `order_edit` (prefix `oed`) and `return_reason_translation` must be added to the registry (F18 owner). F05 Q1 already flagged the return-reason translation.
2. **Field names requested by other specs:** F14 asked for `sales_order.user_email` → this spec names it `customer_email`; `placed_at`, `total_refunded_amount`, `order_line.product_id`, `quantity_fulfilled/returned/refunded` exist as named. F22 asked for `order_line.unit_cost_amount`, `tax_country`, `is_gift_card`, `total_net` (`total_price_net_amount` here), refund-line `amount_net`/`tax_amount` — provided; `sales_order.is_test` provided.
3. **F16 contract:** charged amount semantics (net of refunds), refund events carrying `order_refund_id`, `payment.mark_as_paid` with `kind = exchange_credit`, partial void support, authorization increase, `payment.create_order_payment_link`. F16 must confirm.
4. **Bundle pricing:** v1 assumes the bundle parent line carries the price and components are price-0 stock lines (refunds on parent, stock on children). F11/F15 must confirm; alternative is price distribution to components.
5. **Risk & invoice extension points:** `order.assess_risk` and `invoice.generate` are new sync extension keys (exclusive; selected via `channel_order_settings.risk_app_id` / `invoice_app_id`) — `order.assess_risk` is declared in the contracts registry (F18.15); `invoice.generate` comes with F18.13.
6. **Fulfillment numbering:** F05 says sequences live in `order_number_sequence` keyed by `(kind, scope_key, period_key)`; for `fulfillment` (scope per order) this spec uses `sales_order.next_fulfillment_seq` to avoid one sequence row per order — F05 to confirm.
7. **F10 sequences:** `order_number_sequence.kind` includes `stock_transfer` and `stocktake`; F05 `number_formats` should add formats for them (defaults `TR-{seq:5}`, `ST-{seq:5}`) or F10 keeps fixed formats.
8. **Exchange accounting:** exchange credit recorded as a `manual` refund on the original order + `exchange_credit` transaction on the exchange order. Finance/F22 to confirm reporting treatment.
9. **Return anchor fallback** (E23): fixed 7 days after fulfillment when no delivery info — make configurable?
10. **Order edits increasing value and loyalty** (F20 E9): should increases earn extra points? F18 emits `changes.lines` either way.
