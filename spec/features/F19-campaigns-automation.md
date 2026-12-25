# F19 — Campaigns: Campaign Hub, Automations, Broadcasts, Customer Data & Messaging

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-12, R-07, R-08, R-09, C-20, C-22, C-23, C-25, R-27, C-26, C-28, R-29, R-30, R-31**. Where they conflict with this doc, 03 wins.

**Module:** F19 · **Layer:** 5 (Growth) · **Dashboard:** Store · **Status:** Draft v0.1 · **Baseline:** customer.io (journeys, segments, messaging; compared in `../_research/customer-io-campaigns-proposal.md`), Klaviyo/Shopify Flow (commerce recipes)

> Normative references: `01-conventions.md` (tenancy, IDs, money, events, API, template), `02-entity-registry.md` (tables, prefixes, core events §4, permission resources §5). Cross-module contract with **F20** is defined in §2.2 and must stay in sync with `F20-loyalty-referrals.md`.

---

## 1. Summary

### 1.1 Purpose

F19 turns every storefront and back-office signal into **automated, measurable, consent-aware customer communication**. It is a simplified customer.io built natively on commerce data: the merchant gets a customer data layer (people, events, traits), segments, a journey (workflow) engine with a visual canvas, 23 prebuilt commerce recipes (abandoned cart, win-back, birthday, loyalty …), a messaging stack (email/SMS/push/in-app/WhatsApp/Viber/webhook) with templates and a drag-and-drop email builder, all **transactional notifications** of the platform, broadcasts, deliverability tooling and revenue attribution.

**Campaigns (03 R-27, C-25).** F19 is the platform's **Campaigns** module. Automations (journeys and recipes) and broadcasts are campaign tools, and the **campaign hub** groups them with the other records a marketing initiative uses: promotions, vouchers and code batches (F13), segments, storefront layouts (F27), landing pages (F21), bonus-points rules (F20) and recommendation placements (F11). A campaign ("Black Friday", "Spring launch", "Win back lapsed VIPs") has an objective, a window, channels, a UTM campaign, an optional budget and goal, a **marketing calendar**, a **launch check** and **results** that never count an order twice. Linked records stay owned by their modules; the hub links them, it does not copy them (§5.33–5.34, §6.9, §8.18–8.19, §9.16, §12.21–12.24).

### 1.2 In scope

| Area | Capabilities |
|---|---|
| Campaign hub | Campaigns (objective, window, channels, `utm_campaign`, budget, goal, owner); links to promotions, vouchers, code batches, journeys, broadcasts, segments, storefront layouts, pages, loyalty earn rules, recommendation placements (one campaign per item); UTM inheritance for linked messages; marketing calendar across modules; launch check; campaign results on one attribution source; *Marketing › Campaigns* area with tabs Campaigns · Automations · Broadcasts · Calendar |
| Customer data layer | People = F14 customers (incl. guest profiles) + anonymous `visitor`s; identify/alias/merge; custom profile attributes (typed, PII flag); computed traits (orders count, LTV, AOV, last order, favourite category/brand, predicted next order, RFM, engagement, loyalty tier, best send hour); event ingestion (storefront JS/API, server API) with event schema registry, limits, bot filtering, consent-aware tracking, dedupe; **auto-capture of standard events from Storefront API calls** (§8.2.7); **storefront analytics SDK** (JS core + React/Next.js bindings, consent-manager adapters, §9.15); **tracking health** checks and screen (§8.2.8); projection of core domain events into person timelines; retention |
| Segments | JSON condition grammar (attributes, events with count/window/property filters, order aggregates, product affinity, cart state, consent/reachability, geography, customer group, loyalty, segment membership, RFM, device/locale, date-relative, message activity, journey state), AND/OR nesting; dynamic (incremental + scheduled recompute) and static (manual/CSV/API) segments; system segments (F20 tiers); live size preview & samples; `segment.entered/exited`; membership check for F13 eligibility |
| Journeys | Triggers: event (+ property filters), segment entered/exited, date attribute (birthday, anniversaries, custom dates), recurring schedule ("regular check-ups"), API, inbound webhook, manual; entry filters; re-entry policy; concurrency & conflict policy; exit conditions; conversion goals with window; holdout groups; 25 node types with full config schemas; versioning (draft → immutable published version, enrollment migration); validation; test send, simulation, test enrollments with time scaling; executor with timers, idempotent steps, retries, rate limits; live per-node analytics |
| Recipes | 23 prebuilt, parameterised journeys/broadcast patterns with a simplified "recipe" setup UI, detachable into a normal journey |
| Messaging | Channel providers via F24 (email SES/Postmark/SendGrid/Mailgun/SMTP, SMS Twilio/Vonage/MessageBird, push FCM/APNs/OneSignal, WhatsApp Cloud/Twilio, Viber Business Messages via Infobip/Vonage); sender identities with SPF/DKIM/DMARC verification; Liquid templates (layouts, snippets, locales, versions); email builder block catalog; preview & test send; link tracking with UTM; open tracking (Apple MPP aware); message lifecycle; bounces/complaints → suppression; RFC 8058 one-click unsubscribe; preference center & topics; consent with proof and double opt-in; marketing vs transactional; frequency caps; quiet hours; send-time optimisation; broadcasts with timezone delivery, A/B subject tests, throttling, follow-ups |
| Transactional notifications | Full catalog of customer & staff notifications (account, orders, payments, shipping, returns, invoices, gift cards, back-in-stock, review request, loyalty, staff alerts, weekly digest) with default templates |
| Attribution & analytics | Last-touch click/open attribution with configurable windows, journey goal conversions, holdout lift, revenue per message/journey/node/broadcast, deliverability dashboards |

### 1.3 Out of scope (v1)

- Custom **objects/relationships** and lookup **collections** (customer.io Objects/Collections) — only built-in commerce objects (checkout, order, product…) are available in Liquid/segments.
- Geofences, mobile SDK auto-instrumentation (only device registration + track API), LINE/Slack-to-customer, MMS, AMP email, inbound email parsing, live-chat.
- Ad-audience sync (Meta/Google Customer Match) — via F24 connectors later (Open question).
- Segments of **anonymous visitors** (segments contain customers only; anonymous visitors can be journey enrollments for in-app/web-push/webhook only, §6 BR-F19-61).
- AI-generated copy & AI segment builder are exposed as MCP composite tools (§9.13) but no in-product generative UI in v1.
- Dedicated IP management UI (provider-side configuration only).

- Ad-platform campaign management (creating Google/Meta ads) and automatic ad-spend import; campaign budget is entered manually.
- Campaign approval workflows (linked items keep their own approvals, e.g. message approvals).

### 1.4 Stages (03 R-29)

This document specifies the full module. It is built in stages, and **a slice builds only what its stage needs**. Everything outside the campaigns MVP stays specified here and is not scheduled ahead of it.

**Campaigns MVP** (first part of M4 track T4-A, after F19.35 in M3):

| Area | In the MVP | Later |
|---|---|---|
| Automations | Triggers: `event` (the four recipes' events plus `order.created`, `order.paid`) and `segment_entered`. Nodes: `send_email`, `delay` (mode `duration`), `condition`, `issue_coupon`. Exit conditions, goal "placed an order", re-entry, versions | All other triggers and nodes, holdout, A/B, simulation, `draft_queue`, version migration |
| Ready-made automations | Abandoned cart, Welcome new subscribers, After a purchase, Win back customers (§8.15.0) | The other recipes |
| One-time emails | Audience → Email → Time → Check and send; store time; pause and cancel | Recipient time zone, A/B, throttle, follow-ups |
| Audiences | Computed on demand; one level, "all" or "any"; phrases of §8.20.3 | Stored membership (F19.6), nesting, static lists, CSV, behavioural conditions |
| Email editor | Eight blocks: text, image, button, product, cart items, discount code, divider, footer | Full block catalog (§8.12.2), saved sections, other channels |
| Results | Sent, delivered, human opens, clicks, last-click orders and revenue, unsubscribes; per step | Holdout lift, multi-touch, analytics dashboards |
| Channel | Email | SMS next, then Viber (F19.23) |

Not needed for the MVP: tracking (F19.2, F19.26–F19.28), projection and traits (F19.3, F19.4), membership engine (F19.6), campaign hub (F19.29–F19.33).

**Next, in this order:** birthday · static audiences and CSV · `wait_until` · SMS · tracking and browse abandonment · A/B test for one-time emails · review and replenishment recipes · Viber · campaign hub.

---

## 2. Dependencies

### 2.1 Requires

| Module | What F19 uses |
|---|---|
| F02 | `environment` type (sandbox restrictions, 01 T-3), RBAC, audit log |
| F03 | Usage meters `emails`, `sms`, `push`, `tracked_events`, `profiles` (monthly active), plan entitlements (journeys active, broadcasts/month, retention) |
| F04 | Event bus & outbox (`domain_event`), webhooks for F19 events, API keys (publishable for tracking, secret for server-side), MCP |
| F05 | `store_settings` (name, timezone, legal address, logo, support email), `channel` (storefront URL, currency, default locale), `environment_locale`, `staff_notification_preference`, `exchange_rate` (reporting currency) |
| F07/F08/F09 | Product/variant/category/brand/collection data for Liquid & product affinity; `variant_price_history` (Omnibus prior price); `image_transform_preset` for email images |
| F10 | `stock_notification_request`, `variant.back_in_stock`, `stock.low`, `stock.updated` |
| F11 | `recommendation_placement` (email placements), internal op `recommendation.get_for_message`, `recommendation_event` (email clicks) |
| F13 | Internal op `voucher_code.issue` (unique codes from template voucher), `promotion` read (broadcast recipe), promotion eligibility consumer of segments, `gift_card` read |
| F14 | `customer` (identity, email, phone, locale, birth date, guest profile, stats cache), `customer_group`(+member), `wishlist_item`, `product_review`, `customer.merged` |
| F15 | `checkout` (+lines, `recovery_token`, `last_activity_at`), `checkout.abandoned` etc.; internal ops listed in §2.3 |
| F16 | `payment.transaction.*` events, payment method type (bank transfer) |
| F17 | Tracking URLs/status (shipment tracking in templates) |
| F18 | `sales_order`, `order_line`, `order_fulfillment`, `order_return`, `order_refund`, `order_invoice`, order events; `order.cancel` op (recipe 21) |
| F20 | Loyalty summary, points adjust, loyalty events (§2.2) |
| F22 | Analytics rollups for staff weekly digest; F19 analytics feed F22 dashboards |
| F24 | `integration_connection` for messaging providers and Slack; provider webhooks |
| F25 | `staff_notification` (in-app staff inbox, staff tasks), navigation shell, saved views |
| F21 / F27 | Pages and storefront layouts: read, publish schedule, `*.deleted` (campaign items, C-25) |
| F13 / F20 / F11 (campaign items) | `campaign_item_summary(ids)`, `calendar_entries(range)` for promotions, vouchers, code batches, loyalty earn rules, recommendation placements; F13 `orders_with_allocations(discount_ids, range)` (C-25) |
| F22 (campaign results) | `attributed_orders(utm_campaign, model, range, channels)`, sessions, new customers by `utm_campaign` (C-25) |

### 2.2 Contract with F20 (Loyalty) — binding for both specs

| Direction | Contract |
|---|---|
| F19 → F20 op | `loyalty.points_adjust` `{customer_id, points (signed int), reason_code: "automation", note, idempotency_key: "jen:{enrollment_id}:{node_id}", source_type: "journey", source_id: journey_id, available_immediately: true, expires_in_days?}` → `{ledger_entry_id, balance_after}`; error `LOYALTY_NOT_MEMBER` when program is opt-in and person is not a member (auto-enroll when program is automatic). |
| F19 → F20 op | `loyalty.member.get_summary(customer_id)` → summary object (F20 §9.6) feeding Liquid `loyalty.*` (cached 60 s). |
| F20 → F19 op | `segment.create_system {key, name, definition}` → `{segment_id}`; `segment.archive_system {key}` (tier segments, key `loyalty_tier:{tier_id}`). |
| F20 → F19 op | `person.identity_signals {customer_id | visitor_id}` → `{ip_hashes[], device_fingerprint_hashes[], user_agent_hashes[]}` (last 30 days) for referral fraud checks. |
| F19 emits → F20 | `messaging.consent.changed` (newsletter opt-in earn rule), `tracking.event.recorded` with `is_trusted` (custom-event earn rules). |
| F20 emits → F19 | `loyalty.member.enrolled`, `loyalty.points_earned`, `loyalty.points_available`, `loyalty.points_redeemed`, `loyalty.points_reversed`, `loyalty.points_adjusted`, `loyalty.points_expiring`, `loyalty.points_expired`, `loyalty.tier_changed`, `loyalty.tier_grace_started`, `referral.created/qualified/rewarded/rejected/on_hold/expired` — all usable as journey triggers. |
| Segment condition | type `loyalty` with fields `member_status`, `tier_id`, `balance_available`, `lifetime_points`, `points_expiring_within_days` read from `loyalty_member` / `loyalty_points_lot`. |

### 2.3 Assumptions other modules must honor

| Module | Assumption |
|---|---|
| F13 | Internal op `voucher_code.issue {voucher_id (template voucher, `is_template = true`), customer_id?, email?, starts_at?, expires_at?, prefix?, value_override?, min_spend_override?, source_type: journey|broadcast|loyalty|referral, source_ref, idempotency_key}` → `{voucher_code_id, code, starts_at, expires_at, value_display}`; idempotent per key. `promotion` exposes `starts_at`, `ends_at`, `status`, `name`, `storefront_url?` and (for catalogue promotions) a browsable `collection_id?`; `gift_card.expiring` emitted 30 d (configurable) before expiry. `promotion.eligibility.segment_ids` resolved via F19 `segment.is_member`. **Amended (03 C-06):** the built operation is `voucher.issue_personal_code` (idempotent by `issue_reference`); F19 uses it. |
| F14 | Any email captured anywhere (newsletter form, checkout) resolves to a `customer` row (guest profile when no account) via internal op `customer.find_or_create_guest_profile {email, channel_id, locale}`; `customer.merged {source_customer_id, target_customer_id}` event emitted on merge; `customer.birth_date` (date, nullable) and `birth_date_changed_at`. |
| F15 | `checkout.abandoned` payload includes `furthest_step enum(cart|contact|shipping|delivery|payment)`, `last_activity_at`, `recovery_url`, `email`, `customer_id`, lines with variant ids, `subtotal`, `total`, `currency`, `channel_id`; internal ops `checkout.list_active_containing_variant {variant_id, channel_id, active_within_days}` and storefront op `checkout.create_from_order {order_token}` (reorder links); recovery URL accepts `voucher=<code>` to auto-apply a code. **MVP:** `furthest_step` and `payment_failed` are not in the built event, so one automation covers cart and checkout abandonment (§8.15.0). |
| F10 | Internal ops `stock_notification_request.list_pending {variant_id, channel_id}` and `stock_notification_request.mark_notified {ids, message_id}`; `stock.updated` payload carries `available_quantity` per channel. |
| F11 | Internal op `recommendation.get_for_message {placement_key, context: {product_ids[], order_id?, checkout_id?}, customer_id, channel_id, limit, exclude_product_ids[]}` → products (≤ 2 s; fallback strategy of placement). Placements `email_cross_sell`, `email_browse_abandonment`, `email_cart_recovery`, `email_winback`, `email_digest` seeded. |
| F18 | Order snapshot exposes `status_url` (customer order page), `invoice` asset URL, fulfillment tracking; `order.cancel` internal op accepts actor `automation`; `order.created` payload includes `is_first_order`, `payment_method_types[]`. |
| F25 | `staff_notification` supports `kind = task` with `assignee_user_id`, `due_at`, `link`. |
| F24 | Connector capability `messaging.email|sms|push|whatsapp|viber|slack` with send + delivery-webhook adapters (§8.12.6). |

### 2.4 Consumed by

F13 (segment eligibility), F20 (consent & tracked events, segments), F11 (behavioural events for recommendations), F22 (message/journey stats, tracked events for analytics), F25 (home widgets: recovered revenue, active journeys), F04 webhooks/MCP.

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Person** | A `customer` (registered or guest profile, F14) or an anonymous `visitor`. `person_ref = {customer_id} | {visitor_id}`. Messaging to email/SMS/WhatsApp/Viber requires a customer. |
| **Visitor** | Anonymous browser/app identity keyed by `anonymous_id` (first-party cookie/device id). Linked to a customer by identify; never deleted on link (kept for attribution), events re-pointed. |
| **Identify** | Associating a visitor with a customer (`verified` via customer access token or server key, `unverified` via email typed in a form). |
| **Profile** | `customer_profile` row: custom attributes + computed traits + timezone + engagement of a customer. |
| **Attribute** | Typed custom trait defined in `customer_attribute_definition` (e.g. `skin_type`, `pet_name`). |
| **Computed trait** | System-maintained derived value (e.g. `rfm_segment`, `predicted_next_order_at`). Read-only. |
| **Tracked event** | Row in `tracked_event`: behavioural (storefront/server), page view, or a projection of a domain event. |
| **Event definition** | Schema-registry entry for an event name (properties & types, status active/inferred/blocked). |
| **Segment** | Audience definition: `dynamic` (rules), `static` (explicit list) or `system` (owned by another module). |
| **Journey** | Automation workflow: trigger → graph of nodes. Has versions; one version is `published` and receives new enrollments. |
| **Enrollment** | One person's run through one journey version (`journey_enrollment`). |
| **Node / Edge / Port** | Graph element; nodes have typed output ports (`next`, `true/false`, branch keys, `timeout`, `failure`, `not_sent`); edges connect a port to a node. |
| **Wakeup** | Timer (`scheduled_wakeup`) resuming an enrollment (delay, timeout, time window, retry). |
| **Goal / Conversion** | Event or condition that counts as success within a window after entry; optional exit on conversion. |
| **Holdout** | Random % of eligible entrants held out of all message nodes to measure lift. |
| **Recipe** | Prebuilt, parameterised journey (or broadcast pattern) configured through a simplified form; compiles into a normal journey graph. |
| **Broadcast** | One-off send to a segment snapshot (with optional A/B test and follow-ups). |
| **Transactional notification** | System message triggered by an operational event (order confirmation…), configured in `notification_setting`; ignores marketing consent, respects suppression. |
| **Message class** | `marketing` or `transactional`; decides consent, caps, quiet hours and unsubscribe requirements. |
| **Topic** | Preference-center subscription category (`subscription_topic`). |
| **Consent** | Per customer × channel × topic status with source and proof (`messaging_consent`). |
| **Suppression** | Address-level block (hard bounce, complaint, manual, STOP keyword) in `suppression_entry`. |
| **Reachable** | Person has address for channel ∧ not suppressed ∧ (transactional ∨ consent subscribed for channel/topic) ∧ engagement status ≠ `sunset` for marketing. |
| **Frequency cap** | Max marketing messages per person per channel per rolling window. |
| **Quiet hours** | Local-time window when non-urgent sends are deferred (default SMS/push 21:00–08:00). |
| **STO** | Send-time optimisation: per-person best hour from engagement history. |
| **Attribution** | Linking an order to the last eligible message touch (click within 5 d / human open within 1 d by default). |
| **Machine open** | Open caused by privacy proxies (Apple Mail Privacy Protection) or prefetchers; excluded from "human" metrics. |
| **Sandbox delivery** | In non-production environments only allow-listed recipients receive messages; others get `dropped:sandbox_blocked`. |
| **Reporting currency** | `store_settings` reporting currency used for cross-channel revenue totals (F05 `exchange_rate`). |
| **Campaign** | A named marketing initiative with objective, window, channels, UTM campaign, optional budget and goal (§5.33). |
| **Campaign item** | Link from a campaign to a record owned by F19 or another module. The record keeps its own schedule, status and permissions (§5.34). |
| **Campaign window / results window** | `starts_at`–`ends_at`; results add `attribution_tail_days` so late conversions count. |
| **Launch check** | Advisory readiness checks per item before the campaign starts (§8.18). |
| **Campaigns area** | Dashboard *Marketing › Campaigns* with tabs Campaigns, Automations (journeys & recipes), Broadcasts, Calendar (§12.21). |

---

## 4. User stories

### Merchant admin
- US-F19-01 As an admin I connect Postmark for transactional and SES for marketing email, verify my domain (SPF/DKIM/DMARC) and see green checks before anything is sent from my domain.
- US-F19-02 I enable the "Abandoned cart" recipe by choosing delays, the coupon threshold (cart > 200 PLN ⇒ 10 % unique code) and clicking Activate — without touching a canvas.
- US-F19-03 I see on the home dashboard how much revenue automations recovered this month vs. the holdout group.
- US-F19-04 I configure which transactional notifications are sent (order confirmation, shipped, refund…) and customise each template per locale.
- US-F19-05 In the staging environment I test journeys knowing only allow-listed addresses can receive mail.

### Marketer
- US-F19-10 I build a segment "Bought from category Dogs in the last 180 days, AOV > 150 PLN, email-reachable, not in VIP tier" and see its live size and 20 sample profiles while editing.
- US-F19-11 I draw a journey on a canvas (trigger, waits, branches, messages, coupon), validate it, simulate it on a real profile, send test messages, publish it, and later publish v2 while choosing what happens to people already inside.
- US-F19-12 I send a broadcast to a segment at 10:00 in each recipient's timezone with an A/B subject test on 20 % of the audience; the winner (by click rate) goes to the rest after 4 hours.
- US-F19-13 I design emails in a drag-and-drop builder with product grids, cart lines, coupon and recommendation blocks, preview them with a real customer's data in every locale, and send a test.
- US-F19-14 I define frequency caps (max 3 marketing emails / 7 days) and quiet hours for SMS.
- US-F19-15 I run "regular check-ups": every 30 days customers in segment "Active subscribers" get a personalised digest (new arrivals they'd like, loyalty balance, wishlist price drops).
- US-F19-16 I compare per-node analytics (entered, waiting, converted, revenue) on the canvas and per-variant results of an A/B split.

### Support agent
- US-F19-20 I open a customer and see a timeline of their events, messages (with rendered content), journeys and consent history; I can resend a failed transactional email.
- US-F19-21 I remove a person from a journey and unsuppress an address after the customer fixed their mailbox (with a reason).
- US-F19-22 I record a phone opt-out for SMS marketing with source "phone call".

### Developer
- US-F19-30 I send server-side events (`subscription_renewed`, `quiz_completed`) with my secret key and use them as journey triggers and segment conditions; I register the event schema so the builder offers property pickers.
- US-F19-31 I include the JS snippet (or call the Storefront tracking API from my Next.js server) to send `product_viewed`, `added_to_cart`, page views with consent flags, and call `identify` after login.
- US-F19-32 I trigger a journey via API with a payload (`trigger.*` in Liquid) and an idempotency key.
- US-F19-33 I subscribe to `message.*`, `journey.*`, `segment.*` webhooks to sync with my data warehouse.
- US-F19-34 I render the preference center in my headless storefront via the Storefront API instead of the hosted page.

### Shopper
- US-F19-40 I abandon my cart on mobile, receive an email, click it on my laptop and see the same cart restored.
- US-F19-41 I click "Unsubscribe" in my mail client and am unsubscribed immediately without logging in; from the preference center I keep "Back in stock" but leave "Promotions".
- US-F19-42 I never receive marketing SMS at night in my timezone.
- US-F19-43 I see a personalised on-site banner ("Your 10 % code expires tomorrow") when I return to the store.

### AI agent (MCP)
- US-F19-50 An agent creates a segment from a natural-language description via `segment_create` with a definition it generated, validates it with `segment_preview`, and reports the size.
- US-F19-51 An agent instantiates a recipe (`journey_create_from_recipe`), runs `journey_simulate` for a sample profile and asks the human to publish (publish requires `automations:publish`).
- US-F19-52 An agent analyses `journey_stats_get` and suggests changing the 2nd reminder delay; it cannot send broadcasts unless granted `messages:send_broadcast`.

### Campaigns
- US-F19-53 As a marketer I create "Black Friday 2027", 27 Nov–1 Dec, channels PL and DE, goal 400 000 PLN, budget 20 000 PLN, and link the −20 % promotion, the `BF27` vouchers, two broadcasts, an abandoned-cart variant journey, the home layout and the landing page.
- US-F19-54 I manage journeys and recipes under *Campaigns › Automations* and one-off sends under *Campaigns › Broadcasts*, next to the campaigns that use them.
- US-F19-55 I see campaigns and every scheduled promotion, broadcast and layout publish in one calendar, and spot that the DE broadcast is scheduled after the promotion ends.
- US-F19-56 Before launch the launch check lists "Broadcast 2 not scheduled", "Sender domain for DE not verified", "Landing page is a draft".
- US-F19-57 After the campaign I see sessions, orders, attributed revenue, discount cost, net revenue, new customers and ROI, with every order counted once.
- US-F19-58 (MCP) "Plan a Mother's Day campaign for PL" returns a campaign proposal with draft promotion, broadcast and layout changes for me to review.

---
## 5. Data model

Conventions: "＋ standard columns" = 01 §4 (`id`, `environment_id`, `created_at`, `updated_at`, `created_by`, `updated_by`, `version`, `metadata`, `private_metadata`). Append-only tables list their columns explicitly and omit `updated_*`/`version`/metadata. All tables are environment-scoped (E). PII columns are marked **(PII)** — they are encrypted at rest where noted and erased/anonymised on F14 GDPR erasure (§8.1.5).

Tables owned (registry): `visitor`, `tracked_event`, `customer_attribute_definition`, `segment`, `segment_membership`, `journey`, `journey_version`, `journey_enrollment`, `journey_step_execution`, `scheduled_wakeup`, `broadcast`, `message_template`, `message_template_version`, `messaging_channel_config`, `sender_identity`, `message`, `message_event`, `subscription_topic`, `messaging_consent`, `suppression_entry`, `frequency_cap_policy`, `notification_setting`, `conversion_attribution`.

**NEW — not in registry** (listed in §17): `automation_settings`, `customer_profile`, `push_device` (prefix `pdv`), `event_definition` (prefix `evd`), `journey_node_stat`, `messaging_consent_event`, `message_daily_stat`.

### 5.1 `automation_settings` — NEW — not in registry

Purpose: 1:1 per environment; global tracking, messaging and attribution settings. Created with defaults when the environment is created.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | `environment_id` UNIQUE | |
| `tracking_consent_mode` | enum(required\|implied\|disabled) | N | `required` | | `required`: behavioural storefront events are accepted only with `context.consent.analytics = granted`; `implied`: accepted unless `denied`; `disabled`: storefront tracking off (server events and domain projections only) |
| `event_retention_days` | integer | N | 395 | 90–760, ≤ plan entitlement | Raw `tracked_event` retention (≈ 13 months) |
| `message_body_retention_days` | integer | N | 30 | 7–90 | Rendered body retention for `message` |
| `auto_register_events` | boolean | N | true | | Unknown event names become `event_definition(status=inferred)` |
| `auto_register_attributes` | boolean | N | false | | Unknown traits in `identify` create inferred attribute definitions (else ignored with warning) |
| `bot_filtering_enabled` | boolean | N | true | | §8.2.3 |
| `auto_capture` | jsonb | N | `{"enabled":true,"events":{"search_performed":"server","added_to_cart":"server","removed_from_cart":"server","checkout_started":"server","checkout_step_completed":"server","product_list_viewed":"client","product_viewed":"client","page_viewed":"client"}}` | keys ⊆ auto-capturable events §8.2.7; values `server\|client\|both` | Per standard event: who records it. `server` = recorded from the Storefront API call, client copies superseded (BR-F19-141); `client` = only storefront-sent events; `both` = record both (debugging only, double counts) |
| `tracking_health_thresholds` | jsonb | N | `{"order_session_link_pct":70,"min_daily_sessions":20,"schema_mismatch_pct":5}` | | §8.2.8 alert thresholds |
| `attribution_click_window_hours` | integer | N | 120 | 1–720 | Last-click window (5 d) |
| `attribution_open_window_hours` | integer | N | 0 | 0–168; 0 disables open attribution | Human-open window. Default 0 since R-31 (was 24): opens earn no revenue credit unless the merchant turns it on |
| `attribution_event` | enum(order_created\|order_paid) | N | `order_created` | | Which order event creates attribution |
| `attribution_include_transactional` | boolean | N | false | | Whether transactional messages can receive attribution |
| `default_timezone_fallback` | text | N | store timezone | IANA tz | When person timezone unknown |
| `quiet_hours` | jsonb | N | see note | schema §5.1.1 | Per channel quiet hours |
| `send_time_default_hour` | smallint | N | 10 | 0–23 | STO fallback (local) |
| `sandbox_allowlist` | jsonb | N | `{"emails":[],"domains":[],"phones":[]}` | ≤ 200 entries each | Only used in non-production environments (01 T-3) |
| `is_marketing_paused` | boolean | N | false | | Global kill switch: all marketing sends dropped with `marketing_paused`, journeys keep running |
| `link_tracking_default` | boolean | N | true | | |
| `open_tracking_default` | boolean | N | true | | |
| `utm_defaults` | jsonb | N | `{"utm_source":"{{store.slug}}","utm_medium":"{{message.channel}}","utm_campaign":"{{campaign.utm_campaign | default: source.slug}}","utm_content":"{{source.node_key}}"}` | Liquid allowed | §8.12.4 |
| `preference_center` | jsonb | N | `{"mode":"hosted","headless_url":null,"show_global_unsubscribe":true,"logo_asset_id":null,"accent_color":"#111111"}` | | Hosted page vs headless storefront URL `{url}?token=` |
| `one_click_unsubscribe_scope` | enum(topic\|all_marketing) | N | `topic` | | What List-Unsubscribe POST unsubscribes from |
| `double_opt_in` | jsonb | N | `{"email":{"mode":"countries","countries":["DE","AT","CH"]},"sms":{"mode":"always"},"whatsapp":{"mode":"always"},"viber":{"mode":"always"}}` | mode `always\|never\|countries` | When DOI is required (§8.11.3) |
| `sunset_policy` | jsonb | N | `{"enabled":false,"action":"exclude_marketing"}` | action `exclude_marketing\|unsubscribe` | Set by recipe 20 |
| `profile_trait_settings` | jsonb | N | `{"rfm_window_days":365,"favorite_window_days":365,"engaged_days":90}` | | §8.3 |
| `reporting_currency` | char(3) | Y | NULL ⇒ store default currency | FK → currency.code | |
| `channel_locale_policy` | jsonb | N | `'{}'` | `{ "<channel_id>": {"mode": "recipient\|always", "locale": "de-DE"} }`; locale ∈ channel locales | Per sales channel: `recipient` (default) follows BR-F19-82; `always` forces every customer message of that channel into one locale (e.g. a German storefront sends German even to a profile stored as `pl`) |
| `template_variables` | jsonb | N | `'{}'` | ≤ 50 keys, key `^[a-z][a-z0-9_]{0,39}$`, value text ≤ 1 000, Liquid not evaluated; per-locale values `{"key": {"default": "…", "de-DE": "…"}}` allowed | Merchant-defined constants exposed as `{{ vars.<key> }}` in every template (e.g. `free_shipping_threshold_text`, `returns_policy_url`). Editable in *Messaging › Settings › Variables*; `automation_settings.update` op; audit-logged |

Notes:
- §5.1.1 `quiet_hours` schema: `{ "sms": {"enabled": true, "start": "21:00", "end": "08:00", "days": [1,2,3,4,5,6,7]}, "push": {...}, "whatsapp": {...}, "viber": {...}, "email": {"enabled": true, "start": "21:00", "end": "08:00", "days": [1,2,3,4,5,6,7]} }` — email is enabled by default for marketing (BR-F19-164); times in recipient local time, or in `default_timezone_fallback` (store time) while the person's timezone is unknown; `start > end` means overnight window.

### 5.2 `visitor`

Purpose: anonymous storefront/app identity; source of anonymous events; linked to a customer on identify.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | (metadata unused) |
| `anonymous_id` | text | N | | 8–128 chars, `[A-Za-z0-9_\-:.]`; UNIQUE (environment_id, anonymous_id) | Client-generated id (cookie `_cx_aid`, device id) |
| `customer_id` | uuid | Y | | FK → customer.id ON DELETE SET NULL | Linked customer after identify |
| `identity_link_type` | enum(verified\|unverified) | Y | | required when customer_id set | §8.1.2 |
| `identified_at` | timestamptz | Y | | | |
| `first_seen_at` | timestamptz | N | now() | | |
| `last_seen_at` | timestamptz | N | now() | | Updated at most once per 60 s |
| `first_touch` | jsonb | N | `'{}'` | | `{utm_source, utm_medium, utm_campaign, referrer_host, landing_path, channel_id}` |
| `last_touch` | jsonb | N | `'{}'` | | Same shape, latest session start |
| `channel_id` | uuid | Y | | FK → channel.id | Last channel seen |
| `locale` | text | Y | | BCP-47 | From context |
| `timezone` | text | Y | | IANA | From context (`Intl` on client) |
| `country` | char(2) | Y | | | IP geolocation (country level only) |
| `device_type` | enum(desktop\|mobile\|tablet\|app_ios\|app_android\|other) | Y | | | |
| `last_ip_hash` | text | Y | | HMAC-SHA256(env salt, /24 for IPv4, /48 for IPv6) | Fraud & bot signals, never raw IP |
| `device_fingerprint_hash` | text | Y | | | Optional client-supplied fingerprint, hashed |
| `user_agent_hash` | text | Y | | | |
| `attributes` | jsonb | N | `'{}'` | ≤ 16 KB | Anonymous traits (e.g. `quiz_result`), copied to profile on identify if absent there |
| `event_count` | integer | N | 0 | | Cache |
| `is_suspected_bot` | boolean | N | false | | §8.2.3 — excluded from journeys & stats |
| `merged_into_visitor_id` | uuid | Y | | FK → visitor.id | When two anonymous ids are aliased |

Indexes: `UNIQUE (environment_id, anonymous_id)`; `(environment_id, customer_id) WHERE customer_id IS NOT NULL`; `(environment_id, last_seen_at)` (retention purge); `(environment_id, device_fingerprint_hash)`.
Notes: visitors without events for `event_retention_days` and without customer link are hard-deleted by the retention job.

### 5.3 `customer_profile` — NEW — not in registry

Purpose: 1:1 extension of F14 `customer` owned by F19: custom attribute values, computed traits and messaging-relevant derived data. F14 owns identity columns; F19 never writes `customer`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `customer_id` | uuid | N | | PK; FK → customer.id ON DELETE CASCADE | |
| `environment_id` | uuid | N | | | |
| `attributes` | jsonb | N | `'{}'` | keys ∈ `customer_attribute_definition.key`; ≤ 64 KB | Custom attribute values (typed per definition) |
| `traits` | jsonb | N | `'{}'` | | Full computed-trait object (§8.3 catalog) |
| `timezone` | text | Y | | IANA | Resolution order §8.3.4 |
| `timezone_source` | enum(explicit\|device\|address\|ip\|fallback) | Y | | | |
| `locale` | text | Y | | | Messaging locale (customer.locale ?? last visitor locale ?? channel default) |
| `first_seen_at` | timestamptz | Y | | | Earliest of linked visitors / customer.created_at |
| `last_seen_at` | timestamptz | Y | | | Last storefront activity |
| `last_order_at` | timestamptz | Y | | | Trait (indexed copy) |
| `orders_count` | integer | N | 0 | | Trait (indexed copy, non-cancelled orders) |
| `ltv_reporting_amount` | numeric(19,4) | N | 0 | | Net revenue (paid − refunded) in reporting currency |
| `aov_reporting_amount` | numeric(19,4) | Y | | | |
| `rfm_segment` | enum(champions\|loyal\|potential_loyalist\|new\|promising\|need_attention\|about_to_sleep\|at_risk\|cannot_lose\|hibernating\|lost) | Y | | | §8.3.2 |
| `rfm_score` | char(3) | Y | | `[1-5]{3}` | R, F, M quintiles |
| `predicted_next_order_at` | timestamptz | Y | | | §8.3.3 |
| `favorite_category_id` | uuid | Y | | FK → category.id ON DELETE SET NULL | |
| `favorite_brand_id` | uuid | Y | | FK → brand.id ON DELETE SET NULL | |
| `engagement_status` | enum(new\|engaged\|at_risk\|unengaged\|sunset) | N | `new` | | §8.3.5 |
| `last_email_open_at` | timestamptz | Y | | human opens only | |
| `last_email_click_at` | timestamptz | Y | | | |
| `best_send_hour` | smallint | Y | | 0–23 local | STO |
| `is_test_profile` | boolean | N | false | | Test enrollments/simulations allowed; excluded from analytics |
| `traits_computed_at` | timestamptz | Y | | | |
| `updated_at` | timestamptz | N | now() | | |
| `version` | integer | N | 1 | | |

Indexes: `(environment_id, rfm_segment)`; `(environment_id, last_order_at)`; `(environment_id, predicted_next_order_at)`; `(environment_id, engagement_status)`; GIN `(attributes jsonb_path_ops)`.
Notes: row created lazily on first write or by backfill job (F19.1) for all customers. Customers created by F14 get a profile within 1 min (consumer of `customer.created`).

### 5.4 `push_device` — NEW — not in registry (prefix `pdv`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `customer_id` | uuid | Y | | FK → customer.id ON DELETE CASCADE | one of customer_id/visitor_id required |
| `visitor_id` | uuid | Y | | FK → visitor.id ON DELETE CASCADE | |
| `platform` | enum(ios\|android\|web) | N | | | |
| `provider` | enum(fcm\|apns\|onesignal\|web_push_vapid) | N | | | |
| `token_encrypted` | bytea | N | | KMS-encrypted (PII) | Device/registration token or web-push subscription JSON |
| `token_hash` | text | N | | UNIQUE (environment_id, token_hash) | Dedupe |
| `app_id` | text | Y | | ≤ 128 | Bundle id / web origin |
| `app_version`, `os_version` | text | Y | | ≤ 32 | |
| `locale` | text | Y | | | |
| `timezone` | text | Y | | | |
| `permission_status` | enum(granted\|denied\|provisional) | N | `granted` | | |
| `is_active` | boolean | N | true | | false after provider says unregistered or 270 d inactivity |
| `last_seen_at` | timestamptz | N | now() | | |
| `invalidated_at` | timestamptz | Y | | | |

Indexes: `UNIQUE (environment_id, token_hash)`; `(environment_id, customer_id) WHERE is_active`; `(environment_id, visitor_id) WHERE is_active`.

### 5.5 `customer_attribute_definition`

Purpose: schema of custom profile attributes usable in segments, conditions, Liquid (`customer.attributes.<key>`), identify traits and the update-attribute node.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `key` | text | N | | `^[a-z][a-z0-9_]{0,63}$`; UNIQUE (environment_id, key); reserved words §6 BR-F19-05 | |
| `label` | text | N | | ≤ 120 | Dashboard label |
| `description` | text | Y | | ≤ 500 | |
| `data_type` | enum(string\|number\|boolean\|date\|datetime\|enum\|string_list\|json) | N | | immutable once used (BR-F19-06) | |
| `enum_options` | jsonb | Y | | required for enum: `[{"value":"oily","label":"Oily"}]` ≤ 200 | |
| `is_pii` | boolean | N | false | | Masked in UI for users without `customers:read`; excluded from exports/webhooks unless `customers:export`; erased on GDPR erasure |
| `is_writable_from_storefront` | boolean | N | false | | Can be set by publishable-key `identify` traits |
| `is_writable_by_customer` | boolean | N | false | | Exposed in Storefront account profile update |
| `status` | enum(active\|inferred\|archived) | N | `active` | | `inferred` = auto-registered, needs review |
| `default_value` | jsonb | Y | | typed | |
| `usage_count` | integer | N | 0 | | Cache: segments/journeys/templates referencing it |
| `sort` | integer | N | 0 | | |

Indexes: `UNIQUE (environment_id, key)`; `(environment_id, status)`.
Limits: ≤ 200 non-archived definitions per environment; string values ≤ 2 048 chars; string_list ≤ 100 items × 256 chars; json ≤ 8 KB.

**Relationship to customer types (03 C-20).** Two kinds of custom customer data coexist: (1) **traits** here — event/identify-driven, can be auto-inferred, written by journeys (`update attribute` node) and storefront `identify`, also for anonymous visitors; (2) **customer-type attributes** — merchant-curated typed fields owned by F06/F14 (e.g. measurements, trade licence number), edited on the customer form. F19 reads (2) but never writes it: segment builder condition source **"Customer field"** lists the `customer_type` attributes (operators per F06 input type), Liquid exposes `customer.type` (slug) and `customer.fields.<attribute_slug>` (display value; `.raw` for the typed value), and journey branch conditions can test them. Trait keys and attribute slugs live in separate namespaces, so they never collide.

### 5.6 `event_definition` — NEW — not in registry (prefix `evd`)

Purpose: event schema registry (custom and built-in names) driving validation, builder pickers and blocking.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | `^[a-z][a-z0-9_.]{0,63}$`; UNIQUE (environment_id, name) | `product_viewed`, `quiz_completed`, `order.created` |
| `kind` | enum(behavioural\|page\|domain_projection\|custom) | N | | | Built-ins seeded for registry §4 names |
| `display_name` | text | N | | ≤ 120 | |
| `description` | text | Y | | ≤ 1 000 | |
| `status` | enum(active\|inferred\|blocked) | N | `active` | | `blocked` events are dropped at ingestion |
| `is_system` | boolean | N | false | | Built-in; properties schema fixed by platform |
| `properties_schema` | jsonb | N | `'{}'` | schema §5.6.1 | |
| `enforcement` | enum(none\|warn\|reject) | N | `warn` | | Behaviour on schema mismatch |
| `allowed_sources` | text[] | N | `{storefront,server}` | ⊆ {storefront, server, journey, import} | |
| `first_seen_at`, `last_seen_at` | timestamptz | Y | | | |
| `volume_30d` | bigint | N | 0 | | Updated daily |

§5.6.1 `properties_schema`:
```json
{
  "properties": {
    "product_id": {"type": "id", "id_prefix": "prd", "required": true},
    "price": {"type": "money"},
    "quiz_score": {"type": "number", "min": 0, "max": 100},
    "answers": {"type": "string_list"},
    "plan": {"type": "enum", "values": ["monthly", "yearly"]}
  },
  "additional_properties": true
}
```
Property types: `string | number | boolean | datetime | money ({amount,currency}) | id | enum | string_list | object`.
Limit: ≤ 1 000 definitions per environment (inferred auto-registration stops at 500 inferred; further unknown names are rejected `TRACK_EVENT_LIMIT`).

### 5.7 `tracked_event`

Purpose: append-only per-person event stream (behavioural, page, projected domain events, journey-emitted). **Partitioned monthly by `occurred_at`** (01 §15).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (id, occurred_at) | UUIDv7 |
| `environment_id` | uuid | N | | | |
| `customer_id` | uuid | Y | | FK → customer.id (no cascade; anonymised on erasure) | At least one of customer_id/visitor_id |
| `visitor_id` | uuid | Y | | FK → visitor.id | |
| `name` | text | N | | ≤ 64 | Event name |
| `kind` | enum(behavioural\|page\|domain_projection\|custom\|journey) | N | | | |
| `source` | enum(storefront_js\|storefront_api\|storefront_api_auto\|server_api\|domain_projection\|journey\|import\|survey\|link) | N | | | `storefront_api_auto` = recorded by the platform from a Storefront API call (§8.2.7) |
| `is_trusted` | boolean | N | | | true for server_api, domain_projection, journey, import, survey/link (signed) |
| `properties` | jsonb | N | `'{}'` | ≤ 32 KB, ≤ 100 top-level keys, depth ≤ 3 | |
| `context` | jsonb | N | `'{}'` | ≤ 4 KB | `{page:{url,path,title,referrer,page_type}, campaign:{utm_*,message_token,gclid?,fbclid?,ttclid?}, locale, timezone, user_agent_hash, ip_hash, country, device_type, browser_family, os_family, channel_id, consent:{analytics,marketing}, app:{version}, sdk:{name,version}, request_id?}` |
| `channel_id` | uuid | Y | | FK → channel.id | |
| `session_id` | text | Y | | ≤ 64 | Client session (30-min inactivity) |
| `subject_type` | text | Y | | e.g. `order`, `checkout`, `product` | For domain projections & product events |
| `subject_id` | uuid | Y | | | |
| `revenue_amount` | numeric(19,4) | Y | | | Set for order events |
| `currency` | char(3) | Y | | | |
| `message_id` | text | Y | | ≤ 128 | Client-supplied dedupe key |
| `source_event_id` | uuid | Y | | | `domain_event.id` for projections |
| `occurred_at` | timestamptz | N | | ≥ now() − 30 d (import: − retention); ≤ now() + 5 min | |
| `received_at` | timestamptz | N | now() | | |

Indexes (per partition): `(environment_id, customer_id, occurred_at DESC)`; `(environment_id, visitor_id, occurred_at DESC)`; `(environment_id, name, occurred_at)`; `(environment_id, subject_type, subject_id)`; `(environment_id, message_id, received_at)` WHERE message_id IS NOT NULL; GIN `(properties jsonb_path_ops)` on the latest 3 partitions only.
Notes: dedupe uses a 7-day key store (`env:message_id`) plus the index (§8.2.4). Retention: partitions older than `event_retention_days` dropped; aggregates in `customer_profile.traits`, `message_daily_stat` and F22 rollups persist.

### 5.8 `segment`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | ≤ 120; UNIQUE (environment_id, lower(name)) WHERE archived_at IS NULL | |
| `description` | text | Y | | ≤ 1 000 | |
| `kind` | enum(dynamic\|static\|system) | N | | immutable | |
| `system_key` | text | Y | | UNIQUE (environment_id, system_key); required for system | e.g. `loyalty_tier:ltr_…`, `rfm:champions`, `engagement:sunset` |
| `owner_module` | text | Y | | e.g. `F20` | system segments are read-only in UI |
| `definition` | jsonb | Y | | required for dynamic/system; grammar §8.4 | |
| `compiled` | jsonb | Y | | | Compiler output: dependency signals, time-dependency flag, lookback, SQL plan hash |
| `status` | enum(building\|ready\|error\|archived) | N | `building` | | |
| `error` | jsonb | Y | | | Last evaluation error |
| `refresh_mode` | enum(realtime\|hourly\|daily) | N | `realtime` | | `realtime` = incremental + time-based recompute per §8.5 |
| `has_time_dependency` | boolean | N | false | | Relative windows, date-relative, `days_since` |
| `emit_initial_events` | boolean | N | false | | Emit `segment.entered` during the first build (BR-F19-25) |
| `member_count` | integer | N | 0 | | Cache |
| `member_count_reachable_email` | integer | N | 0 | | Cache |
| `member_count_reachable_sms` | integer | N | 0 | | Cache |
| `last_full_evaluated_at` | timestamptz | Y | | | |
| `next_scheduled_evaluation_at` | timestamptz | Y | | | |
| `folder` | text | Y | | ≤ 120 | Grouping |
| `tags` | text[] | N | `{}` | ≤ 20 | |
| `usage` | jsonb | N | `'{}'` | | Cache: `{journeys:[], broadcasts:[], promotions:[], segments:[]}` |
| `archived_at` | timestamptz | Y | | | Archive instead of delete when referenced |

Indexes: `(environment_id, kind, status)`; `UNIQUE (environment_id, system_key)`; `(environment_id, next_scheduled_evaluation_at) WHERE status = 'ready'`.
Limits: ≤ 500 non-archived segments per environment (plan dependent).

### 5.9 `segment_membership`

Purpose: materialised membership history (current members have `exited_at IS NULL`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `segment_id` | uuid | N | | FK → segment.id ON DELETE CASCADE | |
| `customer_id` | uuid | N | | FK → customer.id ON DELETE CASCADE | |
| `entered_at` | timestamptz | N | now() | | |
| `exited_at` | timestamptz | Y | | | |
| `source` | enum(evaluation\|manual\|csv\|api\|journey\|system) | N | | | |
| `added_by` | actor_ref | Y | | | manual/static only |
| `entry_reason` | jsonb | Y | | | Optional evaluation trace (first matching branch) |

Indexes: `UNIQUE (environment_id, segment_id, customer_id) WHERE exited_at IS NULL`; `(environment_id, customer_id) WHERE exited_at IS NULL` (is_member lookups); `(environment_id, segment_id, entered_at)`.
Retention: closed rows (exited) kept 395 days.

### 5.10 `journey`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | ≤ 120 | |
| `description` | text | Y | | ≤ 2 000 | |
| `status` | enum(draft\|active\|paused\|stopped\|archived) | N | `draft` | §7.1 | |
| `active_version_id` | uuid | Y | | FK → journey_version.id | Published version receiving entries |
| `draft_version_id` | uuid | Y | | FK → journey_version.id | At most one draft |
| `trigger_type` | enum(event\|segment_entered\|segment_exited\|date_attribute\|recurring_schedule\|api\|webhook\|manual) | N | | denormalised from active/draft version | For list filters |
| `message_class` | enum(marketing\|transactional) | N | `marketing` | transactional needs justification text & `automations:publish` | Applies to all message nodes |
| `transactional_justification` | text | Y | | ≤ 500; required if transactional | |
| `priority` | smallint | N | 50 | 0–100 | Higher wins when caps force a choice (§8.13) |
| `bypass_frequency_caps` | boolean | N | false | only with marketing class & `automations:publish` | |
| `rate_limit_per_minute` | integer | Y | | 1–60 000 | Per-journey send throttle |
| `starts_at` | timestamptz | Y | | | No entries before |
| `ends_at` | timestamptz | Y | | > starts_at | Auto-stop entries (status → stopped, running enrollments continue) |
| `holdout_percent` | numeric(5,2) | N | 0 | 0–50 | |
| `holdout_executes_data_nodes` | boolean | N | false | | BR-F19-47 |
| `exit_when_unreachable` | boolean | N | true | | Exit `unsubscribed` when no message channel of the journey has been reachable for 7 d (§13 #6) |
| `default_topic_id` | uuid | Y | | FK → subscription_topic.id | Default topic for marketing message nodes |
| `default_sender_identity_ids` | jsonb | N | `'{}'` | `{email: sid, sms: sid}` | |
| `entry_stats` | jsonb | N | `'{}'` | | Rejection counters by reason (BR-F19-42), rolling 30 d |
| `allow_anonymous` | boolean | N | false | event triggers only | Visitors can enroll (BR-F19-61) |
| `recipe_key` | text | Y | | ∈ recipe catalog | Recipe-managed journey |
| `recipe_version` | integer | Y | | | |
| `recipe_settings` | jsonb | Y | | recipe schema §8.15 | |
| `is_recipe_detached` | boolean | N | false | | true ⇒ edited on canvas, recipe form disabled |
| `layout` | jsonb | Y | | `{node_id: {x, y}}`, ≤ 200 entries | Where the step cards stand on the canvas (§8.7.1). Null: never arranged by hand. Drawing only; the executor never reads it |
| `folder` | text | Y | | | |
| `tags` | text[] | N | `{}` | | |
| `stats` | jsonb | N | `'{}'` | | Cache: `{active, entered_30d, converted_30d, revenue_30d, messages_30d}` refreshed every 5 min |
| `activated_at`, `paused_at`, `stopped_at`, `archived_at` | timestamptz | Y | | | |

Indexes: `(environment_id, status)`; `(environment_id, trigger_type) WHERE status = 'active'`; `UNIQUE (environment_id, recipe_key) WHERE recipe_key IS NOT NULL AND status IN ('active','paused') AND recipe_key NOT IN (multi-instance recipes)` (single-instance recipes, §8.15).
Limits: active journeys ≤ plan (Starter 10, Growth 50, Scale 200).

### 5.11 `journey_version`

Purpose: immutable (once published) snapshot of trigger, filters, exits, goal and graph.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `journey_id` | uuid | N | | FK → journey.id ON DELETE CASCADE | |
| `version_number` | integer | N | | UNIQUE (journey_id, version_number) | 1, 2, … |
| `status` | enum(draft\|published\|superseded\|archived) | N | `draft` | §7.2 | |
| `trigger_type` | enum (as journey) | N | | | |
| `trigger_config` | jsonb | N | | schema §8.6.1 | |
| `entry_filter` | jsonb | Y | | segment grammar §8.4 + `event.*` refs | Evaluated at entry |
| `re_entry_policy` | enum(never\|after_cooldown\|always) | N | `never` | | |
| `re_entry_cooldown_seconds` | integer | Y | | required for after_cooldown; 3 600–31 536 000 | Measured from previous **entry** |
| `concurrency_key` | text | Y | | Liquid path e.g. `event.subject.id` | NULL ⇒ one active enrollment per person |
| `concurrency_conflict` | enum(skip\|restart\|merge) | N | `skip` | | §8.6.4 |
| `exit_conditions` | jsonb | N | `'[]'` | §8.6.5 | OR-ed |
| `exit_when_entry_filter_fails` | boolean | N | false | | Re-check filter before each message node |
| `goal` | jsonb | Y | | §8.6.6 | |
| `graph` | jsonb | N | | §8.7 schema; ≤ 200 nodes, ≤ 400 edges, ≤ 512 KB | |
| `validation` | jsonb | N | `'{"errors":[],"warnings":[]}'` | | Last validation result |
| `migration_policy` | enum(keep\|migrate\|exit_all) | Y | | set at publish | Applied to previous version enrollments |
| `migration_unmapped` | enum(keep\|exit) | Y | | | For migrate |
| `change_note` | text | Y | | ≤ 1 000 | |
| `published_at` | timestamptz | Y | | | |
| `published_by` | actor_ref | Y | | | |
| `graph_hash` | text | N | | SHA-256 of canonical JSON | |

Indexes: `UNIQUE (environment_id, journey_id, version_number)`; `(environment_id, journey_id, status)`.
Invariant: published/superseded rows are immutable (DB trigger rejects updates except `status`).

### 5.12 `journey_enrollment`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | (metadata usable by API) |
| `journey_id` | uuid | N | | FK → journey.id | |
| `journey_version_id` | uuid | N | | FK → journey_version.id | Changes only by migration |
| `customer_id` | uuid | Y | | FK → customer.id | one of customer_id/visitor_id |
| `visitor_id` | uuid | Y | | FK → visitor.id | Anonymous enrollment |
| `concurrency_value` | text | N | `''` | ≤ 256 | Resolved `concurrency_key` (empty = per person) |
| `status` | enum(active\|waiting\|completed\|exited\|failed) | N | `active` | §7.3 | |
| `engine` | text | N | `postgres` | | Executor that runs this enrollment (EP-6) |
| `current_node_id` | text | Y | | | |
| `waiting_for` | jsonb | Y | | `{type: delay|event|condition|time_window|send_time|retry, node_id, until, event_names[], wakeup_id}` | |
| `context` | jsonb | N | `'{}'` | ≤ 256 KB | `{trigger:{...}, event:{...}, events:[...], data:{<node_key>: output}, coupons:{<node_key>: {...}}, vars:{}}` |
| `trigger_type` | text | N | | | |
| `trigger_event_id` | uuid | Y | | | tracked_event / domain_event id; UNIQUE (environment_id, journey_id, trigger_event_id) WHERE NOT NULL |
| `trigger_subject_type` | text | Y | | | `checkout`, `order`, … |
| `trigger_subject_id` | uuid | Y | | | |
| `entered_at` | timestamptz | N | now() | | |
| `exited_at` | timestamptz | Y | | | |
| `exit_reason` | enum(completed\|exit_node\|exit_condition\|goal_reached\|entry_filter_failed\|manual\|journey_stopped\|version_migration\|person_deleted\|merged_duplicate\|unsubscribed\|restart\|error) | Y | | | |
| `exit_detail` | jsonb | Y | | | |
| `is_holdout` | boolean | N | false | | |
| `is_test` | boolean | N | false | | Test enrollment (excluded from stats) |
| `time_scale` | numeric(8,4) | N | 1 | 0.0001–1; < 1 only when is_test | Delay compression |
| `split_assignments` | jsonb | N | `'{}'` | | `{<node_id>: "<branch_key>"}` |
| `goal_deadline_at` | timestamptz | Y | | | entered_at + goal window |
| `converted_at` | timestamptz | Y | | | |
| `conversion_detail` | jsonb | Y | | | `{event_name, order_id, revenue{amount,currency}, reporting_amount}` |
| `messages_sent` | smallint | N | 0 | | |
| `step_count` | integer | N | 0 | ≤ 1 000 | Guard |
| `last_step_at` | timestamptz | Y | | | |
| `lease_owner` | text | Y | | | Executor lease |
| `lease_expires_at` | timestamptz | Y | | | |

Indexes: `UNIQUE (environment_id, journey_id, customer_id, concurrency_value) WHERE status IN ('active','waiting') AND customer_id IS NOT NULL`; same for `visitor_id`; `(environment_id, customer_id, status)`; `(environment_id, journey_id, status)`; `(environment_id, journey_id, entered_at)`; `(environment_id, goal_deadline_at) WHERE converted_at IS NULL AND goal_deadline_at IS NOT NULL`.
Retention: finished enrollments kept 395 days, then aggregated into stats and deleted.

### 5.13 `journey_step_execution`

Purpose: append-only execution log per node visit. **Partitioned monthly by `started_at`.**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (id, started_at) | |
| `environment_id` | uuid | N | | | |
| `enrollment_id` | uuid | N | | FK → journey_enrollment.id | |
| `journey_id` | uuid | N | | | |
| `journey_version_id` | uuid | N | | | |
| `node_id` | text | N | | | |
| `node_type` | text | N | | | |
| `visit_no` | smallint | N | 1 | | >1 only after migration re-entry |
| `idempotency_key` | text | N | | `{enrollment_id}:{node_id}:{visit_no}`; UNIQUE (environment_id, idempotency_key, started_at) | |
| `attempt` | smallint | N | 1 | ≤ 6 | |
| `status` | enum(started\|succeeded\|skipped\|waiting\|failed\|retry_scheduled) | N | | | |
| `outcome_port` | text | Y | | | Port taken |
| `output` | jsonb | Y | | ≤ 16 KB | e.g. `{message_id}`, `{voucher_code_id, code_last4}`, `{http_status, duration_ms}` |
| `skip_reason` | text | Y | | | `skip_if_matched`, `not_reachable`, `holdout`, `send_mode_dont_send`… |
| `error_code` | text | Y | | | |
| `error_message` | text | Y | | ≤ 2 000 | |
| `started_at` | timestamptz | N | now() | | |
| `finished_at` | timestamptz | Y | | | |

Indexes: `(environment_id, enrollment_id, started_at)`; `(environment_id, journey_id, node_id, started_at)`; `(environment_id, status, started_at) WHERE status = 'failed'`.
Retention: 395 days.

### 5.14 `scheduled_wakeup`

Purpose: durable timers.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `kind` | enum(delay\|wait_timeout\|time_window\|send_time\|retry\|goal_deadline\|date_trigger\|recurring_trigger\|broadcast_slot\|segment_refresh) | N | | | |
| `enrollment_id` | uuid | Y | | FK → journey_enrollment.id ON DELETE CASCADE | Enrollment timers |
| `journey_id` | uuid | Y | | FK → journey.id | Trigger timers |
| `broadcast_id` | uuid | Y | | FK → broadcast.id | Timezone slots / A/B winner |
| `segment_id` | uuid | Y | | FK → segment.id | Scheduled recompute |
| `node_id` | text | Y | | | |
| `wake_at` | timestamptz | N | | | |
| `payload` | jsonb | N | `'{}'` | | e.g. `{tz:"Europe/Warsaw"}` for broadcast slots |
| `status` | enum(pending\|claimed\|fired\|cancelled) | N | `pending` | | |
| `claimed_by` | text | Y | | | Worker id |
| `claimed_at` | timestamptz | Y | | | Reclaimed after 5 min |
| `attempts` | smallint | N | 0 | | |

Indexes: `(wake_at) WHERE status = 'pending'` — **Deviation from 01 §1 T-1**: the timer scanner is a platform "cross-env" job; the index intentionally starts with `wake_at`. Also `(environment_id, enrollment_id) WHERE status = 'pending'`; `(environment_id, journey_id, kind)`.
Notes: fired/cancelled rows deleted after 7 days.

### 5.15 `journey_node_stat` — NEW — not in registry

Purpose: live per-node counters for canvas analytics (incremented transactionally with step executions; reconciled nightly from logs).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `journey_version_id` | uuid | N | | PK part; FK → journey_version.id | |
| `node_id` | text | N | | PK part | |
| `journey_id` | uuid | N | | | |
| `entered` | bigint | N | 0 | | Enrollments that reached the node |
| `completed` | bigint | N | 0 | | Left through any port |
| `waiting_now` | bigint | N | 0 | ≥ 0 | Gauge |
| `skipped` | bigint | N | 0 | | |
| `failed` | bigint | N | 0 | | |
| `exited_here` | bigint | N | 0 | | Exit nodes / exit conditions while at node |
| `converted_after` | bigint | N | 0 | | Enrollments passing this node that later converted |
| `revenue_reporting_amount` | numeric(19,4) | N | 0 | | Attributed (message nodes) or goal revenue (others) |
| `port_counts` | jsonb | N | `'{}'` | | `{"true": 812, "false": 301}` |
| `updated_at` | timestamptz | N | now() | | |

### 5.16 `broadcast`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | ≤ 120 | Internal name |
| `status` | enum(draft\|scheduled\|sending\|paused\|sent\|cancelled\|failed) | N | `draft` | §7.5 | |
| `channel` | enum(email\|sms\|push\|in_app\|whatsapp\|viber) | N | | | |
| `message_class` | enum(marketing\|transactional) | N | `marketing` | transactional needs justification | |
| `transactional_justification` | text | Y | | ≤ 500 | e.g. "Store closure notice" |
| `audience` | jsonb | N | | `{include_segment_ids:[], exclude_segment_ids:[], filter?: SegmentDefinition}` ≥ 1 include | |
| `audience_snapshot_at` | timestamptz | Y | | | Set when sending starts |
| `recipient_count` | integer | Y | | | Snapshot size |
| `template_id` | uuid | N | | FK → message_template.id | |
| `template_version_id` | uuid | Y | | FK → message_template_version.id | Pinned at schedule time |
| `sender_identity_id` | uuid | Y | | FK → sender_identity.id | Default per channel if NULL |
| `topic_id` | uuid | Y | | FK → subscription_topic.id; required for marketing email/SMS | |
| `promotion_id` | uuid | Y | | FK → promotion.id | Liquid `promotion.*` & recipe 22 |
| `send_mode` | enum(immediate\|scheduled\|recipient_timezone) | N | `scheduled` | | |
| `send_at` | timestamptz | Y | | required unless immediate; ≥ now()+5 min | For recipient_timezone: the **local wall-clock** taken from this value in `send_at_timezone` |
| `send_at_timezone` | text | Y | | IANA | Reference tz for recipient_timezone mode |
| `timezone_fallback` | text | Y | | IANA | When person tz unknown |
| `throttle_per_minute` | integer | Y | | 10–100 000 | |
| `respect_quiet_hours` | boolean | N | true | | |
| `override_frequency_caps` | boolean | N | false | needs `messages:send_broadcast` + `automations:publish` | |
| `ab_test` | jsonb | Y | | schema §8.14.2 | |
| `follow_ups` | jsonb | N | `'[]'` | ≤ 3; schema §8.14.3 | |
| `utm_campaign` | text | Y | | ≤ 100 | Default slug(name) |
| `stats` | jsonb | N | `'{}'` | | Cache from message_daily_stat |
| `scheduled_by` | actor_ref | Y | | | |
| `started_at`, `completed_at`, `cancelled_at` | timestamptz | Y | | | |

Indexes: `(environment_id, status, send_at)`; `(environment_id, created_at DESC)`.

### 5.17 `message_template`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `key` | text | N | | slug; UNIQUE (environment_id, key) | Stable reference (`order_confirmation`) |
| `name` | text | N | | ≤ 120 | |
| `kind` | enum(message\|layout\|snippet) | N | `message` | | Layout wraps messages (`{{ content }}`); snippets via `{% snippet 'key' %}` |
| `channel` | enum(email\|sms\|push\|in_app\|whatsapp\|viber\|webhook) | N | | layouts/snippets: email only or `any` via webhook N/A | |
| `category` | enum(marketing\|transactional) | N | `marketing` | | Default message class hint; footer requirements §6 |
| `editor` | enum(visual\|code\|plain) | N | `visual` | email: visual/code; others plain | |
| `layout_template_id` | uuid | Y | | FK → message_template.id (kind=layout, channel=email) | |
| `published_version_id` | uuid | Y | | FK → message_template_version.id | Latest published |
| `draft_version_id` | uuid | Y | | FK → message_template_version.id | |
| `is_system` | boolean | N | false | | Default transactional template (cannot delete; can reset to default) |
| `system_key` | text | Y | | notification key | |
| `description` | text | Y | | ≤ 500 | |
| `folder` | text | Y | | | |
| `tags` | text[] | N | `{}` | | |
| `usage` | jsonb | N | `'{}'` | | Cache `{journeys:[{id,node_id}], broadcasts:[], notifications:[]}` |
| `archived_at` | timestamptz | Y | | | |

Indexes: `UNIQUE (environment_id, key)`; `(environment_id, channel, kind)`; `(environment_id, system_key)`.
Limits: ≤ 2 000 templates per environment.

### 5.18 `message_template_version`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `template_id` | uuid | N | | FK → message_template.id ON DELETE CASCADE | |
| `version_number` | integer | N | | UNIQUE (template_id, version_number) | |
| `status` | enum(draft\|published\|archived) | N | `draft` | published immutable | |
| `default_locale` | text | N | | ∈ environment_locale | |
| `contents` | jsonb | N | | `{ "<locale>": Content }` §5.18.1; ≤ 2 MB total | Per-locale variants |
| `required_objects` | text[] | N | `{}` | computed | e.g. `{checkout}` — drives journey validation |
| `variables_used` | text[] | N | `{}` | computed | `customer.first_name`, … |
| `compiled` | jsonb | Y | | | Per-locale compiled HTML storage keys, size, Gmail-clip flag |
| `lint` | jsonb | N | `'{"errors":[],"warnings":[]}'` | | Liquid syntax, missing alt, missing unsubscribe, size > 102 KB, spammy words, image ratio |
| `change_note` | text | Y | | ≤ 500 | |
| `published_at` | timestamptz | Y | | | |
| `published_by` | actor_ref | Y | | | |

§5.18.1 `Content` per channel:
```json
// email
{ "subject": "{{ customer.first_name | default: 'Hi' }}, you left something behind",
  "preheader": "Your cart is saved for 7 days",
  "from_name": null, "reply_to": null,
  "body": { "type": "visual", "blocks": [ /* §8.12.2 block tree */ ] },     // or {"type":"code","html":"<mjml>…"} 
  "text": null,                                                            // auto-generated from HTML when null
  "headers": { "X-Campaign": "cart" } }
// sms
{ "body": "{{ store.name }}: your cart is waiting {{ checkout.recovery_url | short_link }} Reply STOP to opt out" }
// push
{ "title": "Back in stock!", "body": "{{ product.name }} is available again", "image_url": "{{ product.image_url | image_url: 'push_512' }}",
  "deep_link": "{{ product.url }}", "data": {"product_id": "{{ product.id }}"}, "ttl_seconds": 86400, "badge": null, "sound": "default" }
// in_app
{ "layout": "modal|banner_top|banner_bottom|slide_in|inline", "inline_slot": "pdp_below_price",
  "title": "…", "body_html": "…", "image_url": null, "buttons": [{"label":"Shop now","url":"…","action":"open_url|dismiss"}],
  "display": {"url_patterns": ["/products/*"], "max_impressions": 3, "expires_after_hours": 168, "delay_seconds": 5} }
// whatsapp (provider-approved template)
{ "provider_template_name": "cart_reminder_v2", "language": "pl", "parameters": ["{{ customer.first_name }}", "{{ checkout.total | money }}"],
  "button_url_suffix": "{{ checkout.recovery_token }}" }
// viber (free-form, no pre-approval; message_type follows message class: transactional | promotional)
{ "type": "text|image|text_button|text_image_button", "text": "{{ customer.first_name }}, your cart is waiting (≤ 1 000 chars)",
  "image_url": "{{ checkout.lines[0].image_url | image_url: 'viber_800' }}", "button": {"label": "Return to cart (≤ 30 chars)", "url": "{{ checkout.recovery_url }}"},
  "ttl_seconds": 86400 }
// webhook (used by webhook node "template" mode)
{ "method": "POST", "url": "https://…", "headers": {"Content-Type":"application/json"}, "body": "{ \"email\": {{ customer.email | json }} }" }
```

### 5.19 `messaging_channel_config`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `channel` | enum(email\|sms\|push\|whatsapp\|viber\|slack) | N | | | slack = staff notifications only |
| `provider` | enum(platform_email\|platform_sms\|ses\|postmark\|sendgrid\|mailgun\|smtp\|twilio\|vonage\|messagebird\|fcm\|apns\|onesignal\|web_push_vapid\|whatsapp_cloud\|twilio_whatsapp\|infobip_viber\|vonage_viber\|slack) | N | | | `platform_email` / `platform_sms` = the platform's own **"{Brand} Email Messenger"** / **"{Brand} SMS Messenger"** delivery extensions: installable and paid per send, **not built in**; every other value is an equal alternative (decided 2026-12-03) |
| `integration_connection_id` | uuid | Y | | FK → integration_connection.id; NULL only for platform_email / platform_sms | Credentials live in F24 |
| `name` | text | N | | ≤ 80 | "Postmark – transactional" |
| `purpose` | enum(all\|transactional\|marketing) | N | `all` | | Routing (§8.12.5) |
| `is_default` | boolean | N | false | one default per (channel, purpose) | |
| `status` | enum(active\|disabled\|error) | N | `active` | | |
| `health` | jsonb | N | `'{}'` | | `{last_success_at, last_error_at, last_error, error_rate_1h}` |
| `rate_limit_per_second` | numeric(10,2) | N | provider default | 0.1–10 000 | Token bucket |
| `daily_quota` | integer | Y | | | Provider quota |
| `settings` | jsonb | N | `'{}'` | provider schema | e.g. Postmark `message_stream`, SES `configuration_set`, Twilio `messaging_service_sid`, APNs `topic`, `environment` |
| `webhook_signing_secret_ref` | secret_ref | Y | | | Delivery event webhook verification |
| `tracking_domain` | text | Y | | FQDN; CNAME verified | Click/open/unsubscribe host (`click.shop.pl`) |
| `tracking_domain_status` | enum(pending\|verified\|failed) | Y | | | |
| `sms_settings` | jsonb | Y | | `{allowed_countries:[], max_segments: 3, unicode_policy: "allow|transliterate", short_links: true, short_link_domain: null}` | |

Indexes: `(environment_id, channel, purpose, is_default)`; partial UNIQUE `(environment_id, channel, purpose) WHERE is_default`.

### 5.20 `sender_identity`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `channel` | enum(email\|sms\|whatsapp\|viber) | N | | | |
| `channel_config_id` | uuid | Y | | FK → messaging_channel_config.id | NULL ⇒ any config of channel |
| `from_email` | text | Y | | required for email; RFC 5322 | `hello@shop.pl` |
| `from_name` | text | Y | | ≤ 80 | `Shop.pl` |
| `reply_to_email` | text | Y | | | |
| `domain` | text | Y | | lower-case FQDN | Derived from from_email |
| `dns_records` | jsonb | N | `'[]'` | | Expected records `[{type:"TXT|CNAME|MX", host, value, purpose:"spf|dkim|dmarc|return_path|tracking|verification", status:"pending|verified|failed", last_checked_at}]` |
| `verification_status` | enum(pending\|verified\|failed\|degraded) | N | `pending` | §7.6 | |
| `dmarc_policy` | enum(none\|quarantine\|reject\|missing) | Y | | | Detected |
| `last_checked_at` | timestamptz | Y | | | |
| `sms_sender` | text | Y | | E.164 number, short code or alphanumeric (≤ 11 chars) | |
| `sms_sender_type` | enum(long_code\|short_code\|toll_free\|alphanumeric\|messaging_service) | Y | | | |
| `viber_sender_name` | text | Y | | ≤ 28; required for viber | Business sender name exactly as approved by Viber through the provider (shown as the chat name) |
| `viber_service_id` | text | Y | | provider-specific | Provider's sender/service identifier for the approved Viber sender |
| `countries` | char(2)[] | N | `{}` | empty = all | SMS sender per country |
| `is_default` | boolean | N | false | one default per channel | |
| `channel_ids` | uuid[] | N | `{}` | FK → channel.id | Sales channels this identity is default for (e.g. DE store uses `hallo@shop.de`) |

Indexes: `(environment_id, channel, is_default)`; `UNIQUE (environment_id, channel, lower(from_email)) WHERE from_email IS NOT NULL`.

### 5.21 `message`

Purpose: one message to one recipient on one channel. **Partitioned monthly by `created_at`.**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (id, created_at) | `msg_` |
| `environment_id` | uuid | N | | | |
| `channel` | enum(email\|sms\|push\|in_app\|whatsapp\|viber\|webhook\|slack) | N | | | |
| `message_class` | enum(marketing\|transactional) | N | | | |
| `audience` | enum(customer\|staff) | N | `customer` | | |
| `customer_id` | uuid | Y | | FK → customer.id | |
| `visitor_id` | uuid | Y | | FK → visitor.id | in_app/push only |
| `staff_user_id` | uuid | Y | | FK → user_account.id | Staff notifications |
| `to_address` | text | Y | | PII; encrypted; email / E.164 / push_device id | Snapshot at send |
| `to_address_hash` | text | Y | | HMAC | Lookups & suppression |
| `push_device_id` | uuid | Y | | FK → push_device.id | |
| `source_type` | enum(journey\|broadcast\|notification\|test\|api) | N | | | |
| `journey_id`, `journey_version_id`, `enrollment_id` | uuid | Y | | FKs | |
| `node_id` | text | Y | | | |
| `broadcast_id` | uuid | Y | | FK → broadcast.id | |
| `notification_key` | text | Y | | | Transactional catalog key |
| `ab_variant_key` | text | Y | | | Broadcast A/B or journey ab_split branch |
| `template_id` | uuid | Y | | FK → message_template.id | |
| `template_version_id` | uuid | Y | | FK → message_template_version.id | |
| `locale` | text | Y | | | Rendered locale |
| `sender_identity_id` | uuid | Y | | | |
| `channel_config_id` | uuid | Y | | | Provider used |
| `topic_id` | uuid | Y | | FK → subscription_topic.id | |
| `subject` | text | Y | | ≤ 998 | Rendered subject / push title (not PII-free: may contain names) |
| `status` | enum(draft\|queued\|scheduled\|sending\|sent\|delivered\|bounced\|failed\|dropped\|expired) | N | `queued` | §7.4 | |
| `drop_reason` | enum(no_consent\|suppressed\|no_address\|frequency_cap\|quiet_hours_expired\|sandbox_blocked\|marketing_paused\|sunset\|invalid_address\|render_error\|aborted_by_template\|skip_condition\|duplicate\|holdout\|plan_limit\|channel_not_configured\|sender_unverified\|person_deleted) | Y | | | |
| `scheduled_for` | timestamptz | Y | | | Quiet hours / STO / broadcast tz |
| `queued_at` | timestamptz | N | now() | | |
| `sent_at`, `delivered_at` | timestamptz | Y | | | |
| `first_opened_at`, `first_human_opened_at`, `first_clicked_at` | timestamptz | Y | | | |
| `open_count`, `click_count` | integer | N | 0 | | |
| `unsubscribed_at`, `complained_at`, `bounced_at` | timestamptz | Y | | | |
| `converted_at` | timestamptz | Y | | | Attributed order |
| `provider_message_id` | text | Y | | ≤ 256 | |
| `body_storage_key` | text | Y | | object-store key; deleted after `message_body_retention_days` | Rendered HTML/text/JSON |
| `tracked_links` | jsonb | N | `'[]'` | ≤ 200 | `[{i:0, url:"https://…", label:"Shop now", block_id:"b_9"}]` |
| `sms_segments` | smallint | Y | | | |
| `fallback_of_message_id` | uuid | Y | | FK → message.id (logical) | Set on an SMS created by Viber SMS fallback (BR-F19-92); points to the failed Viber message |
| `cost_amount` | numeric(19,4) | Y | | | Provider cost if reported |
| `cost_currency` | char(3) | Y | | | |
| `attempts` | smallint | N | 0 | ≤ 5 | |
| `error_code` | text | Y | | | Provider/platform error |
| `error_message` | text | Y | | ≤ 2 000 | |
| `idempotency_key` | text | N | | UNIQUE (environment_id, idempotency_key, created_at) | `enr:{enrollment_id}:{node_id}:{visit}` / `bct:{broadcast_id}:{customer_id}:{wave}` / `ntf:{key}:{event_id}:{recipient}` |
| `is_test` | boolean | N | false | | |
| `created_at` | timestamptz | N | now() | | |
| `updated_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, customer_id, created_at DESC)`; `(environment_id, journey_id, node_id, created_at)`; `(environment_id, broadcast_id, status)`; `(environment_id, provider_message_id)`; `(environment_id, status, scheduled_for) WHERE status IN ('queued','scheduled')`; `(environment_id, to_address_hash, created_at)`.
Retention: 395 days metadata; body per settings.

### 5.22 `message_event`

**Partitioned monthly by `occurred_at`.** Append-only.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (id, occurred_at) | |
| `environment_id` | uuid | N | | | |
| `message_id` | uuid | N | | FK → message.id (logical; cross-partition) | |
| `customer_id` | uuid | Y | | | Denormalised |
| `event_type` | enum(queued\|scheduled\|sent\|deferred\|delivered\|opened\|clicked\|bounced\|complained\|unsubscribed\|failed\|dropped\|expired\|converted\|displayed\|dismissed\|push_opened\|read\|replied) | N | | | |
| `occurred_at` | timestamptz | N | | | Provider timestamp |
| `received_at` | timestamptz | N | now() | | |
| `provider_event_id` | text | Y | | UNIQUE (environment_id, provider_event_id, occurred_at) | Dedupe |
| `bounce_type` | enum(hard\|soft\|block\|undetermined) | Y | | | |
| `bounce_code` | text | Y | | ≤ 64 | SMTP/enhanced code |
| `link_index` | smallint | Y | | | For clicked |
| `url` | text | Y | | ≤ 2 048 | Clicked target |
| `is_machine_open` | boolean | Y | | | §8.12.3 |
| `is_bot_click` | boolean | Y | | | |
| `user_agent_hash` | text | Y | | | |
| `ip_hash` | text | Y | | | |
| `detail` | jsonb | N | `'{}'` | ≤ 4 KB, redacted | Raw provider fields, drop reason, order_id for converted |

Indexes: `(environment_id, message_id, occurred_at)`; `(environment_id, event_type, occurred_at)`; `(environment_id, customer_id, occurred_at DESC)`.
Retention: 395 days.

### 5.23 `subscription_topic`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `key` | text | N | | slug; UNIQUE (environment_id, key) | `newsletter`, `promotions`, `product_updates`, `back_in_stock`, `loyalty`, `reviews_feedback` (seeded) |
| `name` | text | N | | ≤ 80 **[T]** | |
| `description` | text | Y | | ≤ 300 **[T]** | Shown in preference center |
| `channels` | text[] | N | `{email}` | ⊆ {email, sms, push, whatsapp, viber} | |
| `default_status` | enum(opted_in\|opted_out) | N | `opted_out` | | `opted_in` = implicit subscription for people with channel-level consent (opt-out model) |
| `is_public` | boolean | N | true | | Visible in preference center |
| `requires_double_opt_in` | boolean | N | false | | Overrides automation_settings for this topic |
| `sort` | integer | N | 0 | | |
| `status` | enum(active\|archived) | N | `active` | | |
| `is_system` | boolean | N | false | | Seeded; key immutable |

Translation table: `subscription_topic_translation(environment_id, subscription_topic_id, locale, name, description, updated_at, translated_by, status, source_hash)` per 01 §12 (NEW — not in registry, follows translation pattern).

### 5.24 `messaging_consent`

Purpose: current consent state per customer × channel × topic. `topic_id IS NULL` = channel-level marketing consent ("may we send you marketing by SMS at all").

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `customer_id` | uuid | N | | FK → customer.id ON DELETE CASCADE | |
| `channel` | enum(email\|sms\|push\|whatsapp\|viber) | N | | | |
| `topic_id` | uuid | Y | | FK → subscription_topic.id | |
| `status` | enum(subscribed\|unsubscribed\|pending_confirmation\|not_set) | N | `not_set` | | |
| `address` | text | Y | | PII, encrypted | Email/phone the consent was given for |
| `address_hash` | text | Y | | | Consent follows address: if customer email changes, consent stays only if address re-confirmed (BR-F19-75) |
| `source` | enum(checkout\|signup_form\|account_settings\|preference_center\|import\|api\|admin\|unsubscribe_link\|list_unsubscribe\|sms_keyword\|channel_block\|complaint\|double_opt_in\|sunset_policy\|merge) | N | | | |
| `source_detail` | text | Y | | ≤ 256 | Form id, import job id, staff note |
| `consented_at` | timestamptz | Y | | | |
| `revoked_at` | timestamptz | Y | | | |
| `double_opt_in_sent_at` | timestamptz | Y | | | |
| `double_opt_in_confirmed_at` | timestamptz | Y | | | |
| `double_opt_in_expires_at` | timestamptz | Y | | sent + 7 d | |
| `consent_text` | text | Y | | ≤ 2 000 | Wording shown at capture |
| `ip_address` | inet | Y | | PII, erased after 3 y or on erasure | Proof |
| `user_agent` | text | Y | | ≤ 512 | Proof |
| `channel_id` | uuid | Y | | FK → channel.id | Where captured |

Indexes: `UNIQUE (environment_id, customer_id, channel, COALESCE(topic_id, '00000000-0000-0000-0000-000000000000'))`; `(environment_id, channel, topic_id, status)`; `(environment_id, address_hash)`.

### 5.25 `messaging_consent_event` — NEW — not in registry

Purpose: append-only consent history (legal proof). Kept for the lifetime of the customer + 3 years after revocation (configurable); anonymised on erasure (address/IP removed, status trail kept).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `customer_id` | uuid | N | | FK → customer.id | |
| `channel` | enum(email\|sms\|push\|whatsapp\|viber) | N | | | |
| `topic_id` | uuid | Y | | | |
| `old_status` | text | N | | | |
| `new_status` | text | N | | | |
| `source` | text | N | | as messaging_consent.source | |
| `source_detail` | text | Y | | | |
| `address_hash` | text | Y | | | |
| `consent_text` | text | Y | | | |
| `ip_address` | inet | Y | | PII | |
| `user_agent` | text | Y | | | |
| `actor` | actor_ref | N | | | |
| `message_id` | uuid | Y | | | For unsubscribe links / complaints |
| `occurred_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, customer_id, occurred_at DESC)`.

### 5.26 `suppression_entry`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `channel` | enum(email\|sms\|push\|whatsapp\|viber) | N | | | |
| `address_hash` | text | N | | | HMAC of normalised address |
| `address_masked` | text | N | | `a***@gmail.com` / `+48 *** *** 123` | Display |
| `address_encrypted` | bytea | Y | | PII | For export/unsuppress display to authorised users |
| `reason` | enum(hard_bounce\|soft_bounce_repeated\|complaint\|manual\|invalid_address\|role_address\|spam_trap\|carrier_blocked\|stop_keyword\|channel_blocked\|provider_global) | N | | | |
| `scope` | enum(all\|marketing) | N | | hard_bounce/invalid/spam_trap/provider_global/channel_blocked ⇒ all; complaint/stop_keyword/manual(default) ⇒ marketing | |
| `source_message_id` | uuid | Y | | | |
| `detail` | jsonb | N | `'{}'` | | Bounce code, provider |
| `expires_at` | timestamptz | Y | | soft_bounce_repeated: +7 d | NULL = permanent |
| `is_active` | boolean | N | true | | false after unsuppress/expiry |
| `removed_at` | timestamptz | Y | | | |
| `removed_by` | actor_ref | Y | | | |
| `removal_reason` | text | Y | | ≤ 500; required on manual removal | |

Indexes: `UNIQUE (environment_id, channel, address_hash) WHERE is_active`; `(environment_id, reason, created_at)`.

### 5.27 `frequency_cap_policy`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | ≤ 80 | |
| `channel` | enum(email\|sms\|push\|in_app\|whatsapp\|viber\|any) | N | | | `any` counts all channels |
| `applies_to` | enum(all_marketing\|journeys\|broadcasts) | N | `all_marketing` | | |
| `max_messages` | integer | N | | 1–1 000 | |
| `window_seconds` | integer | N | | 3 600–2 592 000 | Rolling window |
| `on_exceed` | enum(drop\|delay) | N | `drop` | | delay: reschedule when capacity frees, max 24 h, then drop |
| `exempt_journey_ids` | uuid[] | N | `{}` | | Explicit exemptions (also `journey.bypass_frequency_caps`) |
| `is_active` | boolean | N | true | | |

Indexes: `(environment_id, is_active)`. Limit: ≤ 20 policies. Seeded: "Email: max 4 / 7 days", "SMS: max 2 / 7 days", "Push: max 1 / day". The email policy is seeded **active** (BR-F19-163); SMS and push are seeded inactive.

### 5.28 `notification_setting`

Purpose: configuration of transactional notifications from the catalog (§8.16).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `notification_key` | text | N | | ∈ catalog §8.16 | |
| `audience` | enum(customer\|staff) | N | | fixed by catalog | |
| `channel` | enum(email\|sms\|push\|whatsapp\|viber\|in_app\|slack) | N | | | One row per channel |
| `sales_channel_id` | uuid | Y | | FK → channel.id | NULL = all channels; specific row overrides |
| `is_enabled` | boolean | N | catalog default | | |
| `template_id` | uuid | Y | | FK → message_template.id (system template default) | |
| `sender_identity_id` | uuid | Y | | | |
| `delay_seconds` | integer | N | 0 | 0–604 800 | e.g. review request after delivery |
| `conditions` | jsonb | N | `'{}'` | | e.g. `{"min_order_total": {"amount":"1000.00","currency":"PLN"}}` for high-value staff alert; `{"payment_method_types":["bank_transfer"]}` |
| `staff_recipients` | jsonb | Y | | `{user_ids:[], role_ids:[], emails:[], slack_channel: "#orders"}` | staff only; combined with F05 staff_notification_preference |
| `bcc_emails` | text[] | N | `{}` | ≤ 5 | Customer notifications |
| `attach_invoice_pdf` | boolean | N | false | order notifications only | |
| `superseded_by_journey_id` | uuid | Y | | FK → journey.id | Recipe that replaced this notification (BR-F19-104) |

Indexes: `UNIQUE (environment_id, notification_key, channel, COALESCE(sales_channel_id, zero_uuid))`.

### 5.29 `conversion_attribution`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `order_id` | uuid | N | | FK → sales_order.id | |
| `customer_id` | uuid | Y | | FK → customer.id | |
| `model` | enum(last_touch\|journey_goal) | N | | | |
| `touch_type` | enum(click\|open\|goal) | N | | | |
| `message_id` | uuid | Y | | | last_touch only |
| `source_type` | enum(journey\|broadcast\|notification) | N | | | |
| `journey_id`, `journey_version_id`, `enrollment_id` | uuid | Y | | | |
| `node_id` | text | Y | | | |
| `broadcast_id` | uuid | Y | | | |
| `template_id` | uuid | Y | | | |
| `channel` | text | Y | | | |
| `ab_variant_key` | text | Y | | | |
| `touch_at` | timestamptz | N | | | |
| `order_created_at` | timestamptz | N | | | |
| `window_hours` | integer | N | | | Window applied |
| `revenue_amount` | numeric(19,4) | N | | | Order total (gross) at attribution time |
| `currency` | char(3) | N | | | |
| `revenue_reporting_amount` | numeric(19,4) | N | | | Converted at order date rate |
| `refunded_amount` | numeric(19,4) | N | 0 | | Updated on refunds |
| `status` | enum(active\|reversed) | N | `active` | | reversed on cancellation |
| `is_holdout` | boolean | N | false | | journey_goal rows for holdout enrollments (for lift) |
| `created_at`, `updated_at` | timestamptz | N | now() | | |

Indexes: `UNIQUE (environment_id, order_id, model, COALESCE(enrollment_id, zero_uuid))`; `(environment_id, journey_id, created_at)`; `(environment_id, broadcast_id)`; `(environment_id, message_id)`.

### 5.30 `message_daily_stat` — NEW — not in registry

Purpose: pre-aggregated daily metrics per send source; feeds dashboards and F22. Day boundaries in store timezone.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `day` | date | N | | | |
| `source_type` | enum(journey\|broadcast\|notification\|test\|api) | N | | | |
| `source_id` | uuid | Y | | journey/broadcast id | |
| `node_id` | text | Y | | | |
| `notification_key` | text | Y | | | |
| `template_id` | uuid | Y | | | |
| `channel` | text | N | | | |
| `ab_variant_key` | text | Y | | | |
| `queued`, `sent`, `delivered`, `dropped`, `bounced_hard`, `bounced_soft`, `failed` | integer | N | 0 | | |
| `opened`, `opened_unique`, `opened_human_unique`, `clicked`, `clicked_unique` | integer | N | 0 | | |
| `complained`, `unsubscribed`, `converted` | integer | N | 0 | | |
| `revenue_reporting_amount` | numeric(19,4) | N | 0 | | last_touch attributed |
| `cost_reporting_amount` | numeric(19,4) | N | 0 | | SMS/WhatsApp/Viber cost |

Primary key: `(environment_id, day, source_type, COALESCE(source_id), COALESCE(node_id), COALESCE(notification_key), channel, COALESCE(ab_variant_key))` (implementation: surrogate `id` + unique index with coalesced columns). Retention: forever (aggregates).

### 5.31 ER diagram

```mermaid
erDiagram
  customer ||--o| customer_profile : "extends"
  customer ||--o{ visitor : "identified as"
  customer ||--o{ push_device : has
  visitor ||--o{ push_device : has
  customer ||--o{ tracked_event : performs
  visitor ||--o{ tracked_event : performs
  event_definition ||--o{ tracked_event : "describes (by name)"
  customer_attribute_definition ||--o{ customer_profile : "types attributes"
  segment ||--o{ segment_membership : has
  customer ||--o{ segment_membership : "member of"
  journey ||--o{ journey_version : versions
  journey ||--o{ journey_enrollment : has
  journey_version ||--o{ journey_enrollment : "runs"
  journey_version ||--o{ journey_node_stat : "per node"
  journey_enrollment ||--o{ journey_step_execution : logs
  journey_enrollment ||--o{ scheduled_wakeup : timers
  customer ||--o{ journey_enrollment : enrolled
  visitor ||--o{ journey_enrollment : enrolled
  message_template ||--o{ message_template_version : versions
  message_template ||--o| message_template : "layout"
  messaging_channel_config ||--o{ sender_identity : "sends as"
  integration_connection ||--o{ messaging_channel_config : credentials
  broadcast }o--|| message_template : uses
  journey_enrollment ||--o{ message : sends
  broadcast ||--o{ message : sends
  notification_setting }o--|| message_template : uses
  message ||--o{ message_event : events
  message }o--o| subscription_topic : topic
  customer ||--o{ messaging_consent : consents
  subscription_topic ||--o{ messaging_consent : "per topic"
  customer ||--o{ messaging_consent_event : history
  sales_order ||--o{ conversion_attribution : attributed
  message ||--o{ conversion_attribution : "touch"
  journey ||--o{ conversion_attribution : goal
  frequency_cap_policy }o--o{ message : limits
  suppression_entry }o--o{ message : blocks
```

### 5.32 `tracking_daily_stat` — NEW — not in registry

Purpose: daily ingestion counters per event name and source; feeds the tracking-health screen (§8.2.8) and the event registry's `volume_30d`. Grain: store-local day × channel × source × event name.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `local_date` | date | N | | PK part | Store-local day |
| `channel_id` | uuid | Y | | PK part via coalesce; FK → channel.id | NULL = unknown channel |
| `source` | text | N | | PK part; `tracked_event.source` value | |
| `event_name` | text | N | | PK part | |
| `accepted` | integer | N | 0 | | Stored events |
| `duplicate` | integer | N | 0 | | BR-F19-10 |
| `superseded` | integer | N | 0 | | BR-F19-141 |
| `dropped_consent` | integer | N | 0 | | BR-F19-12 |
| `dropped_bot` | integer | N | 0 | | Known bots + flagged visitors |
| `rejected` | jsonb | N | `'{}'` | `{error_code: count}` | `TRACK_*` rejections |
| `schema_warnings` | integer | N | 0 | | `enforcement = warn` mismatches |
| `with_session_id` | integer | N | 0 | | Accepted events that had a `session_id` |
| `sdk_versions` | jsonb | N | `'{}'` | `{"name@version": count}`, ≤ 20 keys | From `context.sdk` |
| `last_seen_at` | timestamptz | Y | | | Latest accepted `received_at` |

PK `(environment_id, local_date, coalesce(channel_id,'0…0'), source, event_name)`. Updated by the ingestion workers with batched upserts (≤ 5 s delay). Retention 400 days.

### 5.33 `marketing_campaign` (prefix `cmp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–128 | |
| `slug` | text | N | | slug rule, unique per env | |
| `utm_campaign` | text | N | = slug | `[a-z0-9_-]{1,100}`, unique per env among non-archived | Inherited by linked messages (BR-F19-151); joins F22 sessions and attribution |
| `objective` | enum(acquisition\|conversion\|retention\|reactivation\|launch\|clearance\|awareness\|other) | N | `conversion` | | |
| `status` | enum(draft\|planned\|archived) | N | `draft` | | *Scheduled / Active / Ended* derived from dates (§7.9) |
| `starts_at` / `ends_at` | timestamptz | Y | | `ends_at > starts_at`; required for `planned` | Window |
| `attribution_tail_days` | smallint | N | 7 | 0–90 | Results window extension |
| `channel_ids` | uuid[] | N | `'{}'` | each FK → `channel.id`; empty = all | |
| `budget_amount` / `budget_currency` | numeric(19,4) / char(3) | Y | | both or neither | Manual spend |
| `goal` | jsonb | Y | | `{metric: revenue\|orders\|new_customers\|sessions\|redemptions\|signups, target}` | |
| `attribution_model` | enum(last_non_direct\|last_touch\|first_touch\|linear\|position_based\|time_decay) | Y | | NULL = F22 default | |
| `owner_user_id` | uuid | Y | | FK → `user_account.id` | |
| `color` | text | N | `slate` | design-token palette name | Calendar colour |
| `description` | text | Y | | ≤ 2 000 | Internal brief |
| `tags` | text[] | N | `'{}'` | ≤ 20 × 32 | |

**Indexes:** UNIQUE `(environment_id, slug)`; UNIQUE `(environment_id, utm_campaign) WHERE status <> 'archived'`; `(environment_id, starts_at, ends_at)`; GIN `(channel_ids)`.

### 5.34 `marketing_campaign_item`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `marketing_campaign_id` | uuid | N | | FK → `marketing_campaign.id` ON DELETE CASCADE | |
| `item_type` | enum(promotion\|voucher\|discount_code_batch\|journey\|broadcast\|segment\|storefront_layout\|page\|loyalty_earn_rule\|recommendation_placement) | N | | | |
| `item_id` | uuid | N | | existence validated (F19 tables directly, others via owner read) | |
| `note` | text | Y | | ≤ 500 | Role in the campaign |
| `sort` | integer | N | 0 | | |
| `created_at` / `created_by` | | N | | | |

**PK** `(environment_id, item_type, item_id)`: an item belongs to at most one campaign. **Index** `(environment_id, marketing_campaign_id, sort)`.

---
## 6. Business rules & invariants

Numbering is grouped by area (gaps intentional): 01–19 data layer, 20–34 segments, 40–69 journeys, 70–99 messaging & consent, 100–109 transactional notifications, 110–119 attribution, 120–129 broadcasts, 130–139 environments & security, 140–149 tracking capture & health (§6.1a).

### 6.1 Customer data layer
- **BR-F19-01** A person is exactly one of: customer (incl. guest profile) or visitor. Email/SMS/WhatsApp/Viber messages can only target customers. Every email captured by any storefront form is resolved to a customer via F14 `customer.find_or_create_guest_profile`.
- **BR-F19-02** A visitor links to at most one customer (`visitor.customer_id`); a customer may have many visitors (devices). Linking is idempotent; re-linking a visitor to a *different* customer is allowed only with a `verified` identify (logout/login on shared device) and does **not** move historic events (only future ones).
- **BR-F19-03** `unverified` identify (publishable key + email, no customer token) may: create/attach a guest profile, link the visitor, set attributes flagged `is_writable_from_storefront` **only if the customer is a guest profile without a password** — it never modifies a registered customer's attributes or consent beyond adding a `pending_confirmation`/`subscribed` consent from an explicit form submission.
- **BR-F19-04** On link, the visitor's events from the last 30 days are re-pointed to the customer (`customer_id` set, `visitor_id` kept); active visitor enrollments are re-pointed (§8.1.3); visitor attributes are copied where the profile has no value.
- **BR-F19-05** Attribute keys must not collide with reserved names: `id, email, phone, first_name, last_name, locale, timezone, created_at, birth_date, groups, traits, attributes, loyalty, tags_system`. `tags` is a seeded `string_list` attribute used by tag nodes.
- **BR-F19-06** `data_type` of an attribute definition is immutable once any profile holds a value or any segment/journey/template references it; changing type requires archive + new key.
- **BR-F19-07** Computed traits are read-only for every actor except the trait engine; attempts via API return `INVALID` (`field=traits.*`).
- **BR-F19-08** Event names: custom `^[a-z][a-z0-9_]{0,63}$`; names containing `.` are reserved for domain projections and cannot be sent by clients (`TRACK_RESERVED_NAME`).
- **BR-F19-09** Storefront (publishable key) events are `is_trusted = false`; server API, domain projections, journey-emitted, survey/link (HMAC-signed) and import events are `is_trusted = true`. Untrusted events can trigger journeys and segments but never loyalty earning (F20 BR-F20-19) or order/payment-sensitive automations (`order_action` nodes require a trusted trigger).
- **BR-F19-10** Dedupe: an event with a `message_id` already seen in the environment within 7 days is accepted with status `duplicate` and not stored again.
- **BR-F19-11** `occurred_at` older than 30 days (non-import) or more than 5 min in the future is rejected (`TRACK_TIMESTAMP_OUT_OF_RANGE`); server-side imports may backfill up to `event_retention_days`. Backfilled events (`occurred_at < now() − 24 h`) never trigger journeys.
- **BR-F19-12** Tracking consent: with `tracking_consent_mode = required`, behavioural storefront events without `context.consent.analytics = granted` are dropped (counted in ingestion metrics, status `consent_missing`), the visitor row is not created and nothing is persisted. Domain projections (orders, checkouts) are always recorded (contract necessity) but `marketing = denied` people are excluded from behavioural-trigger journeys (browse abandonment, price drop by view).
- **BR-F19-13** Bot-flagged visitors' events are stored with no journey/segment effect; known bot user agents are dropped entirely.
- **BR-F19-14** Domain events listed in §8.2.5 are projected into `tracked_event` within 60 s (p95) of the outbox commit, exactly once per `source_event_id`.
- **BR-F19-15** Retention: raw `tracked_event` ≤ `event_retention_days`; segment/condition lookbacks may not exceed it (`SEGMENT_LOOKBACK_EXCEEDS_RETENTION`); order-based conditions use F18 data and have no lookback limit.
- **BR-F19-16** GDPR erasure (F14 `customer.deleted` with erasure): profile attributes/traits deleted, consent addresses/IPs anonymised (status trail kept), tracked events anonymised (`customer_id` → NULL, PII properties removed per definition `is_pii`), message `to_address`/body deleted, enrollments exited `person_deleted`, suppression entries **kept** (hash only) to honour the opt-out.

### 6.1a Tracking capture & health

- **BR-F19-140** Auto-capture (§8.2.7) runs only when the Storefront API request carries `X-Visitor-Id` (→ `anonymous_id`) and the consent check of BR-F19-12 passes for `X-Consent`. Without a visitor id nothing is captured (the call still succeeds). `X-Session-Id` is optional; without it F22 assigns the event to the visitor's open session (30-minute rule).
- **BR-F19-141** When `auto_capture.events[name] = server`, storefront-sent events of that name (`storefront_js`, `storefront_api`) are accepted with result `superseded` and not stored, so one action is never counted twice. Exception: a client event carrying a `message_id` equal to an auto-captured event's `message_id` is treated as `duplicate` (BR-F19-10). With `both`, both copies are stored and the tracking-health screen shows a double-counting warning.
- **BR-F19-142** Auto-captured events have `source = storefront_api_auto` and `is_trusted = false` (the caller holds only a publishable key, BR-F19-09). Their `message_id` is `auto:{request_id}:{n}` so retries of the same API request never create a second event.
- **BR-F19-143** Auto-capture never records an event for a failed operation (4xx/5xx), for a request flagged as bot by the F04 gateway, or for a request served from the platform response cache. Cached responses are the reason `product_viewed`, `product_list_viewed` and `page_viewed` default to `client`.
- **BR-F19-144** `browser_family` and `os_family` are derived from the user agent at ingestion (coarse families such as `chrome`, `safari`, `ios`, `android`; versions dropped) and the raw user agent is discarded, as for IP (§8.2.1).
- **BR-F19-145** Tracking health (§8.2.8) is computed per environment and channel from `tracking_daily_stat` and F22's session-link coverage. It only reads data; it never changes how events are ingested.
- **BR-F19-146** SDK packages (§9.15) send nothing before consent when `tracking_consent_mode = required`. Their consent-manager adapters map the merchant's CMP state to `context.consent {analytics, marketing}`; an unknown or unsupported CMP state counts as not granted.

### 6.2 Segments
- **BR-F19-20** Definitions follow grammar §8.4: depth ≤ 4 groups, ≤ 50 leaf conditions, ≤ 20 segment references, ≤ 1 000 ids per `in` list; no reference cycles (`SEGMENT_CYCLE`).
- **BR-F19-21** Only customers can be members. Customers with `customer.status = deleted` or erased are removed within 5 min.
- **BR-F19-22** Static segments change only via manual add/remove, CSV import (matched by email, customer id, or external_reference; unmatched rows reported; ≤ 1 M rows via F23), API, or journey `static_segment` node.
- **BR-F19-23** System segments (`kind = system`) are created/archived only by their owner module (F20) through internal ops; in UI they are read-only but usable everywhere.
- **BR-F19-24** A segment referenced by an active journey, scheduled broadcast, active F13 promotion or another segment cannot be deleted (`DEPENDENCY`); it can be archived only if no active/scheduled reference exists.
- **BR-F19-25** `segment.entered`/`segment.exited` are emitted for every membership change of dynamic and static segments, except during the **initial build** of a newly created segment (emitted only if `segment.emit_initial_events = true`; default false) to avoid triggering journeys for the whole base.
- **BR-F19-26** Membership changes of a single person caused by one input signal are applied in one transaction across all affected segments; downstream segment references are re-evaluated in topological order.
- **BR-F19-27** Editing a dynamic segment definition triggers a full rebuild; membership diffs during rebuild emit enter/exit events (unless the change is flagged `silent_rebuild` by a user with `segments:write` and confirmed in UI).
- **BR-F19-28** `segment.is_member` (F13) answers from materialised membership; a customer whose membership is still being computed is treated as **not a member** (fail-closed for discounts).

### 6.3 Journeys
- **BR-F19-40** A journey has ≤ 1 draft version and ≤ 1 published version receiving entries. Publishing requires a valid draft (no errors), `automations:publish`, and creates version N+1 (immutable).
- **BR-F19-41** Status transitions per §7.1. `stopped` and `archived` are terminal for entries; `paused` holds new entries (dropped, not queued) and freezes active enrollments: timers that fire while paused are re-scheduled to resume time; messages are not sent while paused.
- **BR-F19-42** Entry evaluation order: journey active ∧ within `starts_at/ends_at` → trigger match (incl. property filters) → person resolution → **re-entry policy** → **concurrency** → **entry filter** → plan limit → holdout assignment → create enrollment. Each rejection increments `entry_rejections` stats by reason.
- **BR-F19-43** Re-entry: `never` = person may enter only once per journey ever (across versions); `after_cooldown` = new entry allowed when `now − last_entered_at ≥ cooldown`; `always` = any time (still subject to concurrency).
- **BR-F19-44** Concurrency: at most one `active|waiting` enrollment per (journey, person, concurrency_value). Conflict policy: `skip` (drop new), `restart` (exit old with `restart`, enter new), `merge` (append trigger event to `context.events` of the active enrollment, max 20, no new enrollment).
- **BR-F19-45** Exit conditions are evaluated on every relevant signal for the person (event or segment change) and before each node execution; first match exits the enrollment with `exit_condition`.
- **BR-F19-46** Goal: evaluated from entry until `goal_deadline_at` (window ≤ 90 days); on match `converted_at` set, `journey.converted` emitted, `conversion_attribution(model=journey_goal)` written; if `exit_on_conversion` the enrollment exits `goal_reached`. Holdout enrollments are evaluated for goals identically.
- **BR-F19-47** Holdout enrollments traverse the graph but every message node, coupon, loyalty and webhook node is **skipped** (`skip_reason = holdout`); attribute/segment/tag nodes still execute only if `holdout_executes_data_nodes = true` (default false).
- **BR-F19-48** Node execution is idempotent per `{enrollment_id}:{node_id}:{visit_no}`; external side effects carry this key (messages, `voucher_code.issue`, `loyalty.points_adjust`, webhook header `Idempotency-Key`). The coupon step calls F13 `voucher.issue_personal_code` with this key as `issue_reference` (03 C-06).
- **BR-F19-49** Graphs are DAGs (no cycles); max path length 100 nodes; max 200 nodes; delays/timeouts ≤ 365 days; total enrollment lifetime ≤ 400 days (exceeding ⇒ exit `error` with detail `max_lifetime`).
- **BR-F19-50** Unconnected output ports are allowed and mean "end of path" (enrollment `completed`); validator emits a warning, not an error, except for `wait_until` timeout and `condition` ports (error: every branch must be explicit).
- **BR-F19-51** Message nodes require a published template of matching channel; a template version is resolved at **execution time** (`latest_published`) unless pinned.
- **BR-F19-52** Templates requiring objects (`required_objects`) must be satisfiable by the trigger context (e.g. `checkout` only with checkout triggers); otherwise publish fails `JRN_TEMPLATE_CONTEXT_MISSING`.
- **BR-F19-53** Marketing journeys must set a topic on each email/SMS/WhatsApp/Viber node (or journey default topic); transactional journeys may not use topic `promotions` and display a warning when containing recommendation/coupon blocks.
- **BR-F19-54** Context objects are **re-fetched** at each node (checkout, order, product, loyalty) so messages show current state; if the subject no longer exists or changed state (checkout completed, order cancelled) the node behaves per `on_subject_missing: skip|exit` (default `exit` for checkout-based recipes).
- **BR-F19-55** Migration on publish (§8.8): policy chosen at publish; waiting enrollments keep existing wakeups when migrated to a node with the same id and type.
- **BR-F19-56** A journey can be edited by many users; drafts use optimistic locking (`expected_version`); concurrent save ⇒ `CONFLICT` with server copy.
- **BR-F19-57** Webhook nodes: HTTPS only, no private/loopback/link-local IPs (SSRF guard, resolved IP checked), timeout 1–15 s (default 10), response ≤ 256 KB, only JSON captured; secrets via `secret_ref` headers.
- **BR-F19-58** `order_action` (cancel/add note/metadata) and `update_metadata` nodes act with actor `{type: automation, id: journey_id}`; publishing such a journey requires the publisher to hold the corresponding permission (`orders:cancel`, `orders:write`, `checkouts:write`).
- **BR-F19-59** Coupon nodes: the voucher must be active and have `personal_code_settings` (F13 §5.8.1). Codes are issued with F13 `voucher.issue_personal_code`, are bound to the customer (and email) and are stored in `context.coupons.<node_key>`; re-execution returns the same code (idempotent). Validity is in whole days (`validity_days`). `value_override`, `min_spend_override` and `starts_at` need an F13 extension and are not in the MVP. Where this document says "template voucher", `is_template` or `voucher_code.issue`, read this rule (03 C-06).
- **BR-F19-60** Loyalty nodes: `LOYALTY_NOT_MEMBER` ⇒ port `failure` if connected else skip; points magnitude ≤ 100 000 per node.
- **BR-F19-61** Anonymous enrollments (`allow_anonymous`): only event triggers; email/SMS/WhatsApp/Viber nodes are skipped `no_address` unless the visitor got identified meanwhile (enrollment re-pointed to customer); in-app, web push, webhook, wait, condition (on visitor attributes/events) nodes work.
- **BR-F19-62** Date triggers fire at `trigger_config.time_of_day` in the **person's timezone** (fallback setting); Feb 29 anniversaries fire on Feb 28 in non-leap years.
- **BR-F19-63** Recurring schedule triggers enroll the audience segment's members at each run; people with an active enrollment are skipped (concurrency); the run itself is idempotent per `(journey_id, run_at)`.
- **BR-F19-64** Inbound webhook trigger tokens are per journey, rotatable; payload ≤ 64 KB; person resolved by configured JSON paths (`customer_id` | `email` | `external_reference` | `phone`); unresolved ⇒ 202 with `person_not_found` (optionally create guest profile when `create_person = true` and email present).
- **BR-F19-65** API trigger (`journey.trigger`) accepts an `Idempotency-Key`; payload available as `trigger.*` in Liquid (≤ 64 KB).
- **BR-F19-66** Rate limit: per-journey `rate_limit_per_minute` delays message nodes (FIFO); queued messages older than 24 h expire (`expired`).
- **BR-F19-67** Recipe journeys (§8.15) are edited only via the recipe form until detached; detaching is irreversible.
- **BR-F19-68** Test enrollments (`is_test`) are allowed only for profiles with `is_test_profile = true` or in non-production environments; they are excluded from stats, attribution and re-entry history; `time_scale < 1` compresses delays (min effective delay 5 s).

### 6.4 Messaging, consent, suppression
- **BR-F19-70** Send eligibility (§8.13) is evaluated immediately before dispatch (not at queue time) in this order: environment sandbox → marketing pause → person exists/not erased → address present & valid → suppression → consent (marketing only) → sunset (marketing only) → frequency caps (marketing only, unless bypass) → quiet hours (deferral) → provider configured & sender verified → render.
- **BR-F19-71** Transactional messages ignore consent, caps, sunset and (by default) quiet hours, but **respect suppression with scope = all** (hard bounces, invalid addresses). Complaint/STOP suppressions (scope marketing) do not block transactional email/SMS/Viber, except WhatsApp which always requires opt-in. A Viber `channel_blocked` suppression (shopper blocked the business in Viber) has scope `all`.
- **BR-F19-72** Marketing consent for email: `subscribed` on (channel, topic) OR (topic.default_status = opted_in AND channel-level consent `subscribed`). An explicit `unsubscribed` at channel level overrides all topics. `pending_confirmation` is not reachable.
- **BR-F19-73** Marketing SMS/WhatsApp/Viber require explicit `subscribed` (no implicit opt-in topics); every marketing SMS must contain opt-out instructions (template lint error if missing `STOP`/localized keyword when sending to US/CA/UK…; warning elsewhere).
- **BR-F19-74** Double opt-in required per `automation_settings.double_opt_in` (by channel & country of the address/channel) or topic flag: consent stays `pending_confirmation` until confirmation; unconfirmed after 7 days → `not_set`.
- **BR-F19-75** Consent is bound to the address: when F14 changes a customer's email/phone, channel consents with a different `address_hash` become `not_set` (event logged, source `address_changed`) unless the change came from a verified flow that re-captured consent.
- **BR-F19-76** Unsubscribe link/List-Unsubscribe POST: unsubscribes immediately (≤ 1 s) from the message's topic (or all marketing for the channel if `one_click_unsubscribe_scope = all_marketing` or no topic); never requires login; token signed (HMAC, message-bound, no expiry for unsubscribe, 90 days for preference changes beyond unsubscribe).
- **BR-F19-77** Every marketing email must include `{{ links.unsubscribe_url }}` (or footer block) and the store's postal address; publish of a marketing template without them fails `TEMPLATE_MISSING_UNSUBSCRIBE`.
- **BR-F19-78** Hard bounce ⇒ suppression (all) immediately; soft bounces: 3 consecutive within 7 days ⇒ `soft_bounce_repeated` suppression 7 days; complaint ⇒ suppression (marketing) + consent `unsubscribed` for all email topics (source complaint).
- **BR-F19-79** SMS keywords (STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, localized e.g. `STOP`/`NIE` configurable) ⇒ SMS channel consent `unsubscribed` + suppression `stop_keyword`; `START`/`UNSTOP` ⇒ removes suppression and sets consent `subscribed` (source sms_keyword).
- **BR-F19-80** Frequency caps count messages with status ∈ {queued, scheduled, sending, sent, delivered} of class marketing in the rolling window; all active policies must pass.
- **BR-F19-81** Quiet hours defer (never drop) unless the deferral exceeds 24 h ⇒ `dropped:quiet_hours_expired`. Journey message nodes may set `ignore_quiet_hours` only for transactional class.
- **BR-F19-82** Locale resolution for rendering: if `automation_settings.channel_locale_policy[channel].mode = always` that locale is used; else `customer_profile.locale` → customer.locale → channel default locale → template default locale; first locale present in template version `contents` is used.
- **BR-F19-83** Render errors (Liquid runtime error, missing required object, `{% abort_message %}`) drop the message (`render_error` / `aborted_by_template`) and the journey continues through `not_sent` port if connected, else `next`.
- **BR-F19-84** Published template versions are immutable; editing creates a draft; publishing makes it the `latest_published` used by unpinned nodes immediately.
- **BR-F19-85** Link tracking rewrites only `http(s)` links in HTML `href` and SMS URLs (when `short_links`); never unsubscribe/preference links, `mailto:`, `tel:`, or links with `data-notrack`. UTM parameters are appended only if absent in the original URL.
- **BR-F19-86** Opens flagged `is_machine_open` (Apple MPP proxy, prefetch within 2 s of delivery from known proxy ranges) do not count as human opens, do not update `last_email_open_at`, do not trigger "opened" waits/goals unless the node opts in, and never drive attribution or A/B winners.
- **BR-F19-87** Clicks flagged `is_bot_click` (security scanners: click < 2 s after delivery, or all links clicked within 1 s, or known scanner IP/UA) are excluded from metrics, attribution and triggers.
- **BR-F19-88** Sender identities must be `verified` (SPF include or return-path aligned, DKIM valid, DMARC record present) before use with own domain; until then only the shared domain of the **{Brand} Email Messenger** extension (when installed) with `reply_to` = merchant address is allowed (≤ 500 emails/day, transactional + test only).
- **BR-F19-156** **No delivery provider is built in** (decided 2026-12-03). A new environment has no email, SMS or other messaging provider. Using a channel requires an active `messaging_channel_config` for it, created by installing a **delivery extension** from the Extensions hub (F24/F25, category *Delivery*): the platform's own `platform_email` / `platform_sms` appear in the same list as SES, Postmark, SMTP, Twilio and the others, with no special placement, and the list is filtered to the needed channel. (a) Building or editing a journey or broadcast with a message node whose channel has no active provider is allowed, but **publish or send fails with `JRN_CHANNEL_NOT_CONFIGURED`**; the canvas marks the node and shows a blocking panel "Sending SMS needs a delivery extension" with the channel's extension chooser; after install and connect, the editor returns to the same node. (b) Transactional notifications (F19.12) without an email provider are dropped with `channel_not_configured`; the dashboard shows a persistent warning "Order confirmation emails are not being sent. Add an email delivery extension." and the setup guide (F25) lists it as a required step. (c) Usage is metered (F03 `emails`, `sms_segments`) only for `platform_email` / `platform_sms`; every other provider is never charged by the platform.
- **BR-F19-89** A provider error classified as transient retries with backoff 30 s, 2 min, 10 min, 1 h, 4 h (5 attempts) then `failed`; permanent errors (invalid recipient) fail immediately and may create suppression.
- **BR-F19-90** WhatsApp messages must use provider-approved templates; business-initiated messages require WhatsApp opt-in regardless of class.
- **BR-F19-92** Viber: messages are free-form (no provider pre-approval) and sent from a `sender_identity` with an approved `viber_sender_name` (verification status is set from the provider, §7.6). Marketing messages go as Viber `promotional`, transactional as `transactional`. Address = customer phone (E.164). When the shopper blocks the business in Viber, the provider event sets Viber channel consent `unsubscribed` (source `channel_block`) and creates suppression `channel_blocked` (scope all) for that phone on channel viber; it is lifted only when the provider reports an unblock or the shopper re-subscribes. **SMS fallback**: a Viber node may set `sms_fallback`; when the Viber message ends `failed` with `RECIPIENT_NOT_ON_VIBER`, or is not `delivered` within `ttl_seconds`, the platform creates one SMS (`fallback_of_message_id` = Viber message, same class/topic, idempotency key `{viber key}:sms`) that goes through normal SMS eligibility (consent, caps, quiet hours). Viber `seen` receipts are stored as `read` events and count as delivered; they are not opens for metrics, attribution or A/B winners.
- **BR-F19-91** In-app messages are stored as `message(status=sent)` when created and become `delivered` on first `displayed` ack; unseen messages expire after `display.expires_after_hours` (`expired`).

### 6.5 Transactional notifications
- **BR-F19-100** Each catalog entry (§8.16) has exactly one default system template per channel; deleting a system template is impossible; "Reset to default" restores the seeded version as a new version.
- **BR-F19-101** A notification fires at most once per (notification_key, source event id, recipient) — idempotency key `ntf:{key}:{event_id}:{recipient}`.
- **BR-F19-102** Staff notifications respect F05 `staff_notification_preference` per user (opt-out per key & channel) and channel restrictions of the user's role assignment (01 §10: staff restricted to channel PL get only PL orders).
- **BR-F19-103** Disabling `order.confirmation` requires confirming a warning; in EU stores the dashboard shows that order confirmation is a legal requirement in many jurisdictions.
- **BR-F19-104** When a recipe that supersedes a notification is activated (back-in-stock recipe 14 ⇒ `stock.back_in_stock`; review recipe 8 ⇒ `review.request`), the notification is disabled and `superseded_by_journey_id` set; deactivating the recipe offers to re-enable it.
- **BR-F19-105** Customer notifications render in the order's language (`sales_order.language`) when present, otherwise per BR-F19-82.

### 6.6 Attribution
- **BR-F19-110** Last-touch attribution per order: the most recent non-bot **click** on a marketing message (journey/broadcast; notifications only if `attribution_include_transactional`) within `attribution_click_window_hours` before the order; if none, the most recent **human open** within `attribution_open_window_hours`; else unattributed. With the default open window of 0 (R-31) only clicks count.
- **BR-F19-111** Only messages sent **before** the order and to the ordering customer (or a visitor that clicked a tracked link and later identified as that customer) are eligible.
- **BR-F19-112** Journey-goal conversions are independent of last-touch (an order can be both); dashboards label them separately ("attributed revenue" vs "goal revenue").
- **BR-F19-113** Cancelled orders set attribution `status = reversed`; refunds increase `refunded_amount`; revenue metrics show gross and net.
- **BR-F19-114** Holdout lift = (conversion rate treatment − conversion rate holdout) / conversion rate holdout, shown with 95 % CI (two-proportion z-test) once each group has ≥ 100 enrollments.

### 6.7 Broadcasts
- **BR-F19-120** Audience is snapshotted when sending starts (`audience_snapshot_at`); people entering the segment later are not added. Eligibility (§8.13) is still checked per message at dispatch.
- **BR-F19-121** `recipient_timezone` mode: each recipient's message is scheduled at the configured local wall-clock time; if that local time already passed when the broadcast starts, the message is sent immediately if within 2 h, otherwise the next day (configurable `late_policy: send_now|next_day|skip`).
- **BR-F19-122** A/B test: test group is random `test_percent` of the snapshot split evenly across variants; winner chosen after `wait_hours` by the metric (ties ⇒ variant A); the remainder receives the winner. Minimum audience 1 000 for A/B (`BROADCAST_AB_AUDIENCE_TOO_SMALL`).
- **BR-F19-123** A scheduled broadcast can be edited until 5 minutes before `send_at`; `sending` broadcasts can be paused/cancelled (unsent messages are not sent; cancellation is final).
- **BR-F19-124** A person receives at most one message per broadcast (idempotency `bct:{broadcast_id}:{customer_id}:{wave}`), and at most one per follow-up wave.

### 6.8 Environments & security
- **BR-F19-130** In non-production environments every outbound customer message (email/SMS/push/WhatsApp/Viber) whose address is not in `sandbox_allowlist` is `dropped:sandbox_blocked` (rendered body retained for preview); webhook nodes are allowed (01 T-3).
- **BR-F19-131** Messages' rendered bodies are viewable only with `messages:read_content`; addresses masked without `customers:read`.
- **BR-F19-132** Preference/unsubscribe tokens never expose customer id or email in clear; URLs never carry PII in query strings (01 Privacy); all tracking endpoints are on the tracking domain or the platform domain.
- **BR-F19-133** Environment clone (F02) copies configuration (attribute/event definitions, segments definitions, journeys as **drafts**, templates, topics, caps, notification settings, sender identities as `pending`) but never people, events, messages, consent, suppression or enrollments.

### 6.9 Campaigns
- **BR-F19-147** Linking an item requires `campaigns:write` and read permission on the item's resource (`automations:read`, `messages:read`, `segments:read`, `discounts:read`, `layouts:read`, `pages:read`, `loyalty:read`, `merchandising:read`). Editing the item uses its own permissions. The hub never changes an item's schedule, status or content.
- **BR-F19-148** `planned` requires `starts_at` and `ends_at`. Derived states: Draft, Scheduled (now < starts_at), Active, Ended (now ≥ ends_at), Archived. The scheduler emits `marketing_campaign.started` / `ended`.
- **BR-F19-149** An item belongs to at most one campaign. Linking an item linked elsewhere → `CAMPAIGN_ITEM_TAKEN` unless `move: true`. This keeps campaign results additive.
- **BR-F19-150** Items scheduled outside the window or in channels the campaign doesn't cover are allowed and reported as warnings `ITEM_OUTSIDE_WINDOW` / `ITEM_CHANNEL_MISMATCH`.
- **BR-F19-151** UTM inheritance: messages of a linked broadcast or journey use the campaign's `utm_campaign` unless the broadcast sets its own (`utm_defaults` resolves `{{campaign.utm_campaign | default: source.slug}}`). Changing `utm_campaign` after the start is rejected (`UTM_LOCKED`).
- **BR-F19-152** Deleting a linked item removes its link (owner `*.deleted`). Archiving keeps links; the `utm_campaign` becomes reusable 365 days after archive.
- **BR-F19-153** Results never double count: orders come from F22 attribution with one model per view (orders with a touchpoint carrying the campaign's `utm_campaign`) plus orders whose F13 discount allocations include a linked promotion/voucher (code-only conversions, credit 1.0); each order counts once per campaign. F19 last-touch message revenue (§8.17) is shown separately and never added to the campaign total.
- **BR-F19-154** Discount cost = Σ F13 allocations of linked promotions, vouchers and code batches on those orders. Net revenue = attributed net sales − discount cost. ROI = (net revenue − budget) / budget, only when a budget exists.
- **BR-F19-155** Channel-restricted users see campaigns whose `channel_ids` intersect their channels and results filtered to them (S-02).

### 6.10 Plain language and safe defaults (R-29, R-31)

- **BR-F19-157** Every trigger, condition, step, setting, drop reason and validation code that the dashboard offers has a phrase or message in the §8.20 catalog. An entry without one is not offered.
- **BR-F19-158** The strict definition (§8.4, §8.6, §8.7) is the only stored form of a rule. Phrases are derived when a rule is read and are never stored.
- **BR-F19-159** New marketing automations have an exit condition on `order.created` for the same customer. The merchant can turn it off. It is off by default for *Welcome new subscribers* and *After a purchase*.
- **BR-F19-160** Before every send the subject is re-checked (BR-F19-54): if the checkout was completed or emptied, or the order was cancelled or returned, the email is not sent and the enrollment exits.
- **BR-F19-161** Inserting a personal detail in the email editor requires a fallback text. A missing value renders the fallback and never causes `render_error`.
- **BR-F19-162** Publishing an automation with a `segment_entered` trigger asks whether to include customers who already qualify and shows their number. The answer is stored in the version (`include_current_members`, default false) and shown on the automation page.
- **BR-F19-163** The seeded policy "Email: max 4 / 7 days" is active in new environments with `on_exceed = drop`. Skipped emails are recorded with `frequency_cap`. A one-time email shows how many customers will be skipped before it is sent. Existing environments keep their setting.
- **BR-F19-164** Marketing email has quiet hours 21:00–08:00 by default, shown to the merchant as sending hours 08:00–21:00. Email outside them is deferred, never dropped, because the window is shorter than the 24 h limit of BR-F19-81.
- **BR-F19-165** In the MVP, publishing affects new enrollments only (`migration_policy = keep`), or the merchant exits everyone (`exit_all`). `migrate` comes with F19.14 part 2.
- **BR-F19-166** Changing a live automation requires `automations:publish` on every surface: dashboard, API and MCP, including AI agents. Moving cards on the canvas (`journey.update` with only `layout`) is not such a change: it needs `automations:write`.
- **BR-F19-167** Imported or back-dated activity never starts an automation: events emitted by F23 imports and events whose `occurred_at` is more than 24 h old are ignored as triggers.
- **BR-F19-168** `issue_coupon.min_days_between_codes` limits how often one customer gets a code from the same automation. When an earlier enrollment of the customer in this automation issued a code within that many days, no code is issued and the enrollment continues through `limited`. Test enrollments do not count. A repeated run of the same step is not "earlier" and returns its own code. *Abandoned cart* uses 90 days.
- **BR-F19-169** An email that shows a code from a `issue_coupon` step reads the code, value and `expires_at` from `coupons.<key>`, never from typed text. If the code is expired, used or deactivated when the email is about to be sent, the email is not sent (`skip_condition`) and the enrollment continues.
- **BR-F19-170** In an email with a cart, every cart link carries the code of the discount block as `voucher=<code>`, so the shopper does not type it (03 C-02). The code is not added when the email shows none.
- **BR-F19-171** The wait before the first *Abandoned cart* email **is** the channel setting `abandonment_threshold_minutes` (F15, 15 minutes to 7 days). Turning the automation on writes the chosen value for its channels through `channel_checkout_settings.update`; 15 minutes is preselected. Without permission for that operation the current value is shown read-only. The F15 default of 60 minutes is unchanged for channels without the automation. Carts are checked every 5 minutes, so an email can be up to 5 minutes later.
- **BR-F19-172** An email that shows a discount code can be published only when every path to it issues that code first. It reads the code as `coupon` (the code issued last; any earlier code step will do) or as `coupons.<step key>` (that step), in a visual or a code email. Only the `next` port of a code step carries a code: a path through `limited` or `failure` does not have it. When `limited` is not connected and the step limits its codes (`min_days_between_codes`), the run continues on `next` without a code, so that counts as a path without one. An unconnected `failure` does not count: it is an accident, and the send is stopped by BR-F19-169. **A code shown conditionally is treated like any other read** (`{% if coupon %}`, `{% unless %}`, a `default` filter): the editor cannot tell reliably that the condition protects the whole text, and one email for both cases is replaced by one email per path.

---

## 7. State machines

### 7.1 Journey

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active : publish (valid draft) [automations:publish]
  active --> paused : pause
  paused --> active : resume
  active --> stopped : stop / ends_at reached
  paused --> stopped : stop
  stopped --> active : publish new version (re-activate)
  draft --> archived : archive
  stopped --> archived : archive (no active enrollments or exit_all)
  archived --> [*]
```
- `stop` options: `let_finish` (running enrollments continue, no new entries) or `exit_all` (exit `journey_stopped`).
- Editing never changes status; publishing a new version of an `active` journey keeps it `active`.

### 7.2 Journey version

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> published : publish
  published --> superseded : newer version published
  draft --> archived : discard draft
  superseded --> archived : no enrollments left (job)
```

### 7.3 Journey enrollment

```mermaid
stateDiagram-v2
  [*] --> active : entry accepted
  active --> waiting : delay / wait_until / time_window / retry / rate limit
  waiting --> active : wakeup fired / awaited event / condition met / timeout
  active --> completed : path ended / exit node
  active --> exited : exit condition / goal exit / manual / journey stopped / restart / person deleted / migration
  waiting --> exited : exit condition / goal exit / manual / journey stopped / person deleted / migration
  active --> failed : unrecoverable node error with on_failure = fail
  completed --> [*]
  exited --> [*]
  failed --> [*]
```
`converted_at` is orthogonal (an enrollment can be active and converted).

### 7.4 Message

```mermaid
stateDiagram-v2
  [*] --> draft : send_mode = draft_queue
  [*] --> queued
  draft --> queued : approved
  draft --> dropped : rejected / expired 72h
  queued --> scheduled : quiet hours / STO / tz slot / cap delay
  scheduled --> queued : time reached
  queued --> dropped : eligibility check failed
  queued --> sending : dispatch
  sending --> sent : provider accepted
  sending --> queued : transient error (retry)
  sending --> failed : permanent error / retries exhausted
  queued --> expired : older than 24h (rate-limited)
  sent --> delivered : delivery receipt
  sent --> bounced : bounce
  delivered --> bounced : async bounce
  sent --> failed : provider failure report
  delivered --> [*]
  bounced --> [*]
  failed --> [*]
  dropped --> [*]
  expired --> [*]
```
Engagement (opened, clicked, complained, unsubscribed, converted) is recorded as `message_event` + timestamp columns, not status changes.

### 7.5 Broadcast

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> scheduled : schedule (valid)
  scheduled --> draft : unschedule (≥ 5 min before)
  scheduled --> sending : send_at reached / send now
  draft --> sending : send now
  sending --> paused : pause
  paused --> sending : resume
  sending --> sent : all waves & follow-ups dispatched
  sending --> cancelled : cancel
  paused --> cancelled : cancel
  scheduled --> cancelled : cancel
  sending --> failed : audience build / systemic error
  sent --> [*]
  cancelled --> [*]
  failed --> [*]
```

### 7.6 Sender identity verification

```mermaid
stateDiagram-v2
  [*] --> pending : created (DNS records generated)
  pending --> verified : all required records valid
  pending --> failed : 72h without valid records
  failed --> pending : re-check requested
  verified --> degraded : periodic check fails (DKIM/SPF missing)
  degraded --> verified : records restored
  degraded --> failed : 72h degraded
```
Viber identities skip DNS: `pending → verified` when the provider's `health_check` confirms the sender name is approved and active for the connection, `failed` when rejected, `degraded` when the provider later reports it inactive. Periodic re-check every 24 h; `degraded` blocks marketing sends from that identity (falls back to default verified identity if configured, else drop `sender_unverified`) and raises a staff alert `staff.integration_error`.

### 7.7 Consent (per customer × channel × topic)

```mermaid
stateDiagram-v2
  [*] --> not_set
  not_set --> pending_confirmation : opt-in where DOI required
  not_set --> subscribed : opt-in (no DOI) / import with proof
  pending_confirmation --> subscribed : confirmation link clicked
  pending_confirmation --> not_set : 7 days without confirmation
  subscribed --> unsubscribed : unsubscribe / complaint / STOP / admin / sunset(unsubscribe)
  unsubscribed --> subscribed : explicit re-opt-in (DOI if required)
  subscribed --> not_set : address changed
```

### 7.8 Segment

```mermaid
stateDiagram-v2
  [*] --> building : created / definition changed
  building --> ready : evaluation succeeded
  building --> error : evaluation failed / timeout
  error --> building : retry / edit
  ready --> building : definition edited
  ready --> archived : archive (no blocking references)
  error --> archived : archive
```

### 7.9 Campaign

```mermaid
stateDiagram-v2
  [*] --> Draft : create
  Draft --> Scheduled : plan (now < starts_at)
  Draft --> Active : plan (starts_at ≤ now)
  Scheduled --> Active : scheduler / marketing_campaign.started
  Active --> Ended : scheduler / marketing_campaign.ended
  Scheduled --> Draft : unplan
  Ended --> Archived : archive
  Draft --> Archived : archive
  Archived --> Draft : unarchive (utm re-validated)
```

---
## 8. Algorithms & computations

### 8.1 Identity resolution

#### 8.1.1 Person resolution (used by every ingestion path)

```
resolve_person(input):                       # input from track/identify/server API/webhook trigger
  if input.customer_token:                   # storefront customer access token (F14)
      return customer(token.customer_id), link_type = verified
  if input.customer_id or input.external_reference (server key only):
      return customer by id / ext ref  (NOT_FOUND → reject server call)
  if input.email (normalised: trim, lower, IDNA domain):
      c = F14.customer.find_by_email(email)
      if not c and input.create_if_missing: c = F14.customer.find_or_create_guest_profile(email, channel, locale)
      return c, link_type = (server key ? verified : unverified)
  if input.anonymous_id:
      v = visitor.upsert(anonymous_id)        # created only if tracking consent allows (BR-F19-12)
      return v.customer_id ? customer(v.customer_id) (attach visitor_id too) : v
  reject REQUIRED(field = anonymous_id|email|customer_id)
```

#### 8.1.2 Identify

```
identify(anonymous_id?, person_input, traits, consent?, context):
  person = resolve_person(person_input with create_if_missing = true)
  if anonymous_id:
     v = visitor.upsert(anonymous_id)
     if v.customer_id is null:
         link(v, person.customer, link_type)
     elif v.customer_id != person.customer.id:
         if link_type == verified: v.customer_id = person.customer.id   # shared device; future events only
         else: return {status: "ignored_conflict"}                     # IDENTIFY_CONFLICT warning
  apply_traits(person.customer, traits, link_type)   # BR-F19-03 / definitions / writability
  if consent: consent.capture(...)                   # §8.11.1 (explicit form opt-in)
  emit tracking.visitor.identified {visitor_id, customer_id, link_type}

link(v, customer, link_type):
  tx:
    v.customer_id = customer.id; v.identity_link_type = link_type; v.identified_at = now
    profile = customer_profile.get_or_create(customer)
    profile.attributes = v.attributes ∪ profile.attributes      # profile wins on conflict
    async job: UPDATE tracked_event SET customer_id = customer.id
               WHERE visitor_id = v.id AND customer_id IS NULL AND occurred_at > now()-30d (batched 5k)
    for e in active enrollments of visitor v:
       if exists active enrollment (e.journey_id, customer, e.concurrency_value): exit e 'merged_duplicate'
       else: e.customer_id = customer.id
    re-evaluate segments for customer (signal: identity)
```

#### 8.1.3 Customer merge (F14 `customer.merged {source, target}`)

1. `customer_profile`: attributes merged (target wins; source fills blanks); traits recomputed for target.
2. Visitors of source → `customer_id = target`.
3. `tracked_event`, `message`, `message_event`, `conversion_attribution`, `segment_membership(static)` rows re-pointed by batched async job (bounded by retention); dynamic memberships recomputed.
4. Consent per (channel, topic): the **most restrictive recent** wins — if either side `unsubscribed` after the other's `subscribed`, result `unsubscribed`; else the latest `subscribed` (source `merge`, proof copied). History events copied.
5. Enrollments: for each journey, if both have active enrollments, keep the older, exit the other `merged_duplicate`; re-entry history unioned.
6. Push devices re-pointed; suppressions are address-based (no change).

#### 8.1.4 Identity signals (for F20)

`person.identity_signals(ref)` returns distinct `last_ip_hash`, `device_fingerprint_hash`, `user_agent_hash` of all visitors linked to the customer (or the visitor) with `last_seen_at > now − 30 d`, plus IP hashes from `tracked_event.context.ip_hash` of the last 30 days (max 50 each).

#### 8.1.5 GDPR erasure

On F14 erasure request completion (`customer.deleted` with `data.erased = true`): delete `customer_profile`, `push_device`; anonymise `messaging_consent(address, ip_address, user_agent)`; `tracked_event`: set `customer_id = NULL`, `visitor_id = NULL`, strip properties whose definition marks `is_pii` and `context.ip_hash/user_agent_hash`; `message`: delete `to_address`, body objects, `subject`; exit enrollments `person_deleted`; remove memberships. Completed within 30 days (target 24 h); progress reported to F14 `gdpr_request`.

### 8.2 Event ingestion

#### 8.2.1 Pipeline

```
ingest(batch, auth):                                    # batch ≤ 100 events, ≤ 500 KB
  for ev in batch:
    r = validate_shape(ev)                              # name regex, sizes, types, timestamp range
    if r.error: result(ev, rejected, r.code); continue
    if auth.kind == publishable and ev.name in RESERVED_OR_DOMAIN: reject TRACK_RESERVED_NAME
    if settings.tracking_consent_mode == disabled and auth.kind == publishable: reject TRACK_DISABLED
    if auth.kind == publishable and not consent_ok(ev.context.consent): drop consent_missing; continue
    if bot_filter.is_known_bot(ev.context.user_agent): drop bot; continue
    if dedupe.seen(env, ev.message_id): result(ev, duplicate); continue
    def = event_definition.get_or_register(ev.name)     # inferred if auto_register_events
    if def.status == blocked: drop blocked; continue
    if auth.source not in def.allowed_sources: reject TRACK_SOURCE_NOT_ALLOWED
    sv = schema_validate(ev.properties, def.properties_schema)
    if sv.errors and def.enforcement == reject: reject TRACK_SCHEMA_MISMATCH(details)
    person = resolve_person(ev)                         # §8.1.1 (no guest creation from track)
    enrich(ev): ip → country & ip_hash (raw IP discarded), UA → device_type, browser_family, os_family (raw UA discarded, BR-F19-144), channel by publishable key,
                campaign.message_token → message_id (click attribution & identify-by-link §8.12.4)
    rate = per_visitor_rate(person, 1 min)
    if rate > 300: flag visitor.is_suspected_bot; store with no downstream effects
    if auth.kind == publishable and settings.auto_capture.events[ev.name] == server: result(ev, superseded); continue   # BR-F19-141
    write tracked_event (is_trusted per BR-F19-09)
    publish internal bus: tracking.event.recorded {…}   # → journeys, segments, F11, F20, F22
    result(ev, accepted, id)
  every result above (accepted | duplicate | superseded | dropped_* | rejected[code]) is counted into tracking_daily_stat (§5.32)
  return 202 {results[]}
```

#### 8.2.2 Limits

| Limit | Value | Error |
|---|---|---|
| Events per request | 100 | `TRACK_BATCH_TOO_LARGE` |
| Request size | 500 KB | `TRACK_PAYLOAD_TOO_LARGE` |
| Event properties | 32 KB, 100 keys, depth 3, string ≤ 2 048, arrays ≤ 100 | `TRACK_PROPERTIES_INVALID` |
| Publishable-key rate | 1 000 events/s per environment, 300/min per visitor | `RATE_LIMITED` (429) / bot flag |
| Server-key rate | 5 000 events/s per environment (plan) | `RATE_LIMITED` |
| Event names | 1 000 definitions (500 inferred) | `TRACK_EVENT_LIMIT` |
| Monthly tracked events | plan meter `tracked_events` | over quota ⇒ behavioural storefront events sampled 0 % (dropped) with dashboard banner; server & domain events still recorded |

#### 8.2.3 Bot filtering

1. Drop: UA matches IAB/known-bot list (crawlers, uptime monitors, headless Chrome without `context.js = true`), empty UA from publishable key.
2. Flag (`is_suspected_bot`): > 300 events/min per visitor; > 50 `product_viewed` / min; session with > 500 page events and no interaction events; IP hash on platform deny-list.
3. Flagged visitors: events stored, excluded from journeys, segments, F11 learning and analytics; unflag automatically after 7 quiet days.

#### 8.2.4 Dedupe

Key `env:{environment_id}:mid:{message_id}` in a TTL store (7 days) set with NX; if the store is unavailable, fall back to index lookup `(environment_id, message_id, received_at > now − 7 d)`. Domain projections dedupe by `source_event_id` (unique per partition window). Events without `message_id` are never deduplicated.

#### 8.2.5 Standard behavioural events (seeded `event_definition`, kind behavioural/page)

| Event | Required properties | Optional |
|---|---|---|
| `page_viewed` | `path` | `url`, `title`, `referrer`, `page_type (home|category|product|search|cart|checkout|account|content)` |
| `product_viewed` | `product_id` | `variant_id`, `price {amount,currency}`, `category_id`, `brand_id`, `list_id` |
| `product_list_viewed` | `list_type (category|collection|search|brand|recommendation)` | `list_id`, `product_ids[]` |
| `search_performed` | `query` | `results_count` |
| `added_to_cart` | `variant_id`, `quantity` | `checkout_id`, `price`, `product_id` |
| `removed_from_cart` | `variant_id`, `quantity` | `checkout_id` |
| `checkout_started` | `checkout_id` | `total` |
| `checkout_step_completed` | `checkout_id`, `step (contact|shipping|delivery|payment)` | |
| `wishlist_added` | `product_id` | `variant_id` |
| `recommendation_clicked` | `placement_key`, `product_id` | `position` |
| `newsletter_form_submitted` | `form_id` | `email` (identify instead recommended) |
| `survey_responded` | `survey_key`, `score` | `comment`, `order_id` — source `survey` (signed link) |
| `push_opened` | `message_id` | |
| `referral_link_clicked` | `code` | |

#### 8.2.6 Domain event projection

Consumer of the outbox (01 §9). Projected name = domain event type; `kind = domain_projection`; properties = curated subset (never full PII snapshot). Person = `data.customer_id` ?? guest profile by `data.email`.

| Domain event (registry §4) | Projected properties |
|---|---|
| `customer.created` | `source (signup|checkout|import|admin)`, `is_guest_profile`, `channel_id` |
| `customer.signed_in` | `method` |
| `customer.group_membership_changed` | `group_id`, `action (added|removed)` |
| `wishlist.item_added/removed` | `product_id`, `variant_id`, `price` |
| `review.submitted/published` | `review_id`, `product_id`, `rating`, `has_media`, `verified_purchase` |
| `checkout.created/updated/email_captured/abandoned/completed` | `checkout_id`, `channel_id`, `subtotal`, `total`, `currency`, `item_count`, `lines[{product_id, variant_id, quantity, unit_price, category_id, brand_id}]` (≤ 50), `furthest_step`, `voucher_codes[]` |
| `payment.transaction.authorized/charged/failed/refunded/canceled` | `transaction_id`, `order_id?`, `checkout_id?`, `amount`, `method_type`, `failure_reason?` |
| `order.created/confirmed/paid/cancelled/refunded/fulfilled` | `order_id`, `number`, `channel_id`, `total`, `subtotal`, `discount_total`, `currency`, `is_first_order`, `payment_method_types[]`, `voucher_codes[]`, `lines[{product_id, variant_id, sku, quantity, unit_price, category_id, brand_id, collection_ids[]}]` (≤ 100), `refund_amount?` |
| `order.fulfillment.created/shipped/delivered` | `order_id`, `fulfillment_id`, `tracking_number`, `carrier`, `line_variant_ids[]` |
| `order.return.requested/approved/received/completed` | `order_id`, `return_id`, `reason_codes[]`, `line_variant_ids[]` |
| `voucher.code_redeemed` | `voucher_id`, `voucher_code_id`, `order_id`, `amount` |
| `gift_card.issued/used/balance_changed/expiring` | `gift_card_id`, `balance`, `currency`, `expires_on`, `role (buyer|recipient)` |
| `loyalty.*`, `referral.*` (F20) | as F20 payload minus internal ids of ledger lots |
| `message.*` (F19) | not projected (queried from `message_event` instead) |
| `segment.entered/exited` | `segment_id` (projected for timeline only; flag `timeline_only`) |
| `journey.enrolled/exited/converted` | `journey_id`, `version`, `exit_reason?` (timeline only) |

Subject-level events without a person (`variant.price_changed`, `variant.back_in_stock`, `stock.low`, `product.published`, `promotion.started/ended`) are **not** projected; they are available as journey triggers through **audience resolvers** (§8.6.2).

#### 8.2.7 Auto-capture from Storefront API calls

The storefront calls the platform's Storefront API for search, cart and checkout anyway. Those calls are the most reliable record of what the shopper did, so the platform records the matching standard event itself instead of trusting every storefront to send it. Storefronts send the identity headers already defined for F22 (`X-Visitor-Id`, `X-Session-Id`, `X-Consent: analytics=1,marketing=0`); the SDK (§9.15) adds them automatically.

| Storefront API operation (owner) | Event recorded | Properties | Default mode |
|---|---|---|---|
| `products.search` (F22) | `search_performed` | `query, query_id, result_count, filters` | server (F22 §10.1 already projects it; this row makes it configurable) |
| `products.list` with category/collection/brand context (F07/F22) | `product_list_viewed` | `list_type, list_id, product_ids[≤ 24]` | client (responses are usually cached) |
| `product.get` by id or slug (F07) | `product_viewed` | `product_id, variant_id?, price, category_id, brand_id` | client (pages are usually rendered and cached server-side) |
| `checkout.create`, `checkout.lines_add` (F15) | `added_to_cart` | `checkout_id, variant_id, product_id, quantity, price` (one event per added line) | server |
| `checkout.lines_update` with lower quantity, `checkout.lines_delete` (F15) | `removed_from_cart` | `checkout_id, variant_id, quantity` | server |
| First of `checkout.email_update`, `checkout.shipping_address_update`, `checkout.delivery_method_update` on a checkout (F15) | `checkout_started` | `checkout_id, total` | server |
| `checkout.email_update` → step `contact`; `checkout.shipping_address_update` → `shipping`; `checkout.delivery_method_update` → `delivery`; `payment.transaction_initialize` for the checkout → `payment` (F15, F16) | `checkout_step_completed` | `checkout_id, step` (once per step per checkout) | server |

Operation names follow the owning module's Storefront API; where an owner names an operation differently, the owner's name governs and the mapping above is updated (03 C-23).

```text
after a Storefront API operation in the table succeeds (F04 gateway post-response hook, async):
  if not settings.auto_capture.enabled or mode(event) == client: return
  if request has no X-Visitor-Id or consent fails BR-F19-12: return          # BR-F19-140
  if response came from cache or request is bot-flagged: return             # BR-F19-143
  ev = {name, properties, anonymous_id: X-Visitor-Id, session_id: X-Session-Id?,
        context: {page.url: Referer header (path only), consent, locale, channel_id, user_agent, ip, sdk: from X-Sdk header},
        message_id: "auto:{request_id}:{n}", source: storefront_api_auto}
  ingest([ev], auth = publishable)                                          # same pipeline §8.2.1
```

Customer tokens on the request identify the person exactly as `events.track` does. The hook adds no latency to the API response (fire-and-forget into the ingestion queue; losses are tolerated and show up in tracking health).

#### 8.2.8 Tracking health

A daily (and on-demand, cached 5 min) check that tells the merchant whether their storefront sends enough good data for F22 reports and F19 journeys. Each check has a status `ok | warning | missing` and a fix hint linking to docs or the setup screen.

| Check | Computation (last 7 store-local days, per channel and all) | Warning when | Missing when |
|---|---|---|---|
| Page views | sessions with ≥ 1 `page_viewed` / sessions | < 90 % | no `page_viewed` in 7 d |
| Product views | `product_viewed` events / `page_viewed` with `page_type = product` | < 80 % | none in 7 d while products are published |
| Add to cart | `added_to_cart` events / F15 checkout line additions | < 90 % | none while checkouts have lines |
| Checkout steps | checkouts with `checkout_step_completed{payment}` / completed checkouts | < 90 % | none in 7 d |
| Orders linked to a session | F22 `analytics.session_link_coverage` (orders with `session_id`) / orders | < `order_session_link_pct` | 0 % with ≥ 10 orders |
| Sessions | daily sessions | < `min_daily_sessions` on a day with orders | 0 while orders exist |
| Consent rate | events dropped `consent_missing` / (accepted + dropped) | > 60 % (informational: the consent manager may be misconfigured) | — |
| Schema quality | `schema_warnings` / accepted | > `schema_mismatch_pct` | — |
| Bot share | `dropped_bot` / (accepted + dropped_bot) | > 30 % (informational) | — |
| Double counting | any event name with mode `both`, or the same action seen from client and server sources | any | — |
| SDK version | `sdk_versions` contains a version marked deprecated | any | — |

Overall status = worst required check (page views, add to cart, checkout steps, orders linked). A change of overall status emits `tracking.health_changed` and, on `warning`/`missing`, a F25 staff notification to users with `automations:write` (at most once per 24 h per environment).

### 8.3 Computed traits

#### 8.3.1 Catalog (Liquid `customer.traits.<key>`, segment condition `attribute` with `trait.<key>`)

| Key | Type | Definition | Refresh |
|---|---|---|---|
| `orders_count` | number | Non-cancelled orders (F14 stats cache) | on order events |
| `ltv` | money (reporting) | Σ paid − refunded, all channels, reporting currency | on order/refund events |
| `aov` | money | ltv / orders_count | on order events |
| `first_order_at` / `last_order_at` | datetime | | on order events |
| `days_since_last_order` | number | derived at read time | read |
| `avg_days_between_orders` | number | mean gap between consecutive orders (≥ 2 orders) | on order events |
| `predicted_next_order_at` | datetime | §8.3.3 | nightly + on order |
| `favorite_category_id` / `favorite_brand_id` | id | §8.3.6 | nightly |
| `top_category_ids` | id[] (≤ 5) | | nightly |
| `rfm_score` / `rfm_segment` | text | §8.3.2 | nightly |
| `engagement_status` | enum | §8.3.5 | nightly + on engagement |
| `last_email_open_at` / `last_email_click_at` / `last_sms_click_at` | datetime | human only | on message events |
| `last_seen_at` / `sessions_30d` / `product_views_30d` | | from tracked events | hourly |
| `cart_status` | enum(none|active|abandoned) | latest checkout state | on checkout events |
| `active_cart_value` | money | | on checkout events |
| `loyalty_tier_id` / `loyalty_balance` | id / number | F20 member read-through | on loyalty events |
| `best_send_hour` | 0–23 | §8.3.7 | weekly |
| `discount_affinity` | number 0–1 | share of orders with any discount | on order events |
| `returns_rate` | number 0–1 | returned units / ordered units | on return events |
| `channels_purchased` | id[] | sales channels with orders | on order events |
| `devices` | text[] | device types seen 90 d | daily |

#### 8.3.2 RFM

```
nightly per environment (customers with ≥ 1 order in rfm_window_days):
  R = days since last order; F = orders in window; M = net revenue in window (reporting)
  r = 6 - quintile(R)   (recent ⇒ 5); f = quintile(F); m = quintile(M)   # quintiles over the population
  if population < 100: use fixed thresholds R:[30,60,90,180], F:[1,2,3,5], M: store-AOV multiples [1,2,4,8]
  segment = first match:
    champions          r∈4..5 ∧ f∈4..5 ∧ m∈4..5
    loyal              f∈4..5 ∧ r∈3..5
    potential_loyalist r∈4..5 ∧ f∈2..3
    new                r=5 ∧ f=1
    promising          r=4 ∧ f=1
    need_attention     r=3 ∧ f∈2..3
    about_to_sleep     r=3 ∧ f=1
    cannot_lose        r∈1..2 ∧ f∈4..5
    at_risk            r∈1..2 ∧ f∈2..3
    hibernating        r=2 ∧ f=1
    lost               otherwise
  write customer_profile.rfm_score = "{r}{f}{m}", rfm_segment; system segments rfm:<segment> updated
```

#### 8.3.3 Predicted next order date

```
if orders_count ≥ 3: gap = median(last 5 inter-order gaps) ; pred = last_order_at + gap
elif orders_count == 2: gap = the single gap blended with store median gap for 2nd→3rd order (50/50)
elif orders_count == 1: gap = store median days first→second order (computed nightly, default 60)
if replenishable products (attribute replenishment_days) in last order:
     pred = min(pred, last_delivery_at + min(replenishment_days × qty))
store predicted_next_order_at; overdue_ratio = (now - last_order_at) / gap  (trait `order_overdue_ratio`)
```

#### 8.3.4 Timezone resolution

`explicit` (identify trait/customer setting) → `device` (latest visitor/push_device tz, 30 d) → `address` (default shipping address country/subdivision → primary tz; multi-tz countries use subdivision map, else capital) → `ip` (country) → `fallback` (`automation_settings.default_timezone_fallback`).

#### 8.3.5 Engagement status

```
engaged_days = settings.engaged_days (90)
if customer created < 30 d ago and no marketing message delivered: new
elif any(human open, click, site visit, order) in last 30 d: engaged
elif any in last engaged_days: at_risk
elif marketing_delivered_90d ≥ 8 and none in last engaged_days and no order in 180 d: unengaged
keep 'sunset' (set only by recipe 20 / sunset policy) until a new engagement → engaged
```

#### 8.3.6 Favourite category/brand

Score per category (ancestor roll-up depth ≤ 2): purchases ×5 (units), add-to-cart ×2, product views ×1, wishlist ×2, decayed by `0.5^(age_days/90)`, within `favorite_window_days`; favourite = argmax with score ≥ 3; `top_category_ids` = top 5.

#### 8.3.7 Best send hour (STO)

Histogram of local hours of the last 20 **human** opens/clicks (90 d); if ≥ 5 samples: hour with max count (ties → earlier hour); else environment-level best hour (mode over all customers, recomputed weekly); else `send_time_default_hour`.

### 8.4 Segment definition grammar

```json
{
  "version": 1,
  "root": {
    "type": "group", "op": "and",
    "conditions": [
      { "type": "product_affinity", "action": "purchased",
        "target": { "kind": "category", "ids": ["cat_dogs"], "include_descendants": true },
        "count": { "operator": "gte", "value": 1 }, "window": { "type": "relative", "last": { "amount": 180, "unit": "day" } } },
      { "type": "order_aggregate", "metric": "aov", "operator": "gt", "value": { "amount": "150.00", "currency": "PLN" } },
      { "type": "consent", "channel": "email", "topic_key": "newsletter", "status": "reachable" },
      { "type": "group", "op": "or", "negate": true, "conditions": [
          { "type": "loyalty", "field": "tier_id", "operator": "in", "value": ["ltr_vip"] },
          { "type": "customer_group", "operator": "in", "value": ["cgr_wholesale"] } ] }
    ]
  }
}
```

#### 8.4.1 Condition types

| `type` | Fields | Notes |
|---|---|---|
| `attribute` | `attribute` (`customer.email|first_name|last_name|phone|locale|created_at|birth_date|is_guest|status|company_name`, `custom.<key>`, `trait.<key>`), `operator`, `value` | Operators by type §8.4.2 |
| `event` | `event` (name), `performed` (bool), `where[]` (property filters `{property, operator, value | value_ref}`), `count {operator, value}` (default `gte 1`), `window`, `channel_id?` | `performed=false` ⇒ "did not perform in window" |
| `order_aggregate` | `metric (orders_count|total_spent|aov|first_order_at|last_order_at|days_since_last_order|max_order_total|discounted_orders_count)`, `operator`, `value`, `window?`, `where {channel_ids?, statuses?}` | Uses F18 data, unlimited lookback |
| `product_affinity` | `action (purchased|viewed|added_to_cart|wishlisted|reviewed|returned)`, `target {kind: product|variant|category|collection|brand|tag, ids[], include_descendants}`, `count`, `window` | purchased/returned from F18; others from events (retention-bound) |
| `cart` | `state (has_active_cart|has_abandoned_cart|no_cart)`, `where {value {operator, amount, currency}, contains {target}, last_activity_within {amount, unit}}` | Latest non-completed checkout |
| `consent` | `channel`, `topic_key?` / `topic_id?`, `status (subscribed|unsubscribed|pending_confirmation|not_set|reachable|unreachable)` | `reachable` = §3 definition incl. suppression & address |
| `geography` | `source (default_shipping_address|default_billing_address|last_order_shipping|ip)`, `field (country|country_area|city|postal_code)`, `operator (in|not_in|starts_with|is_set)`, `value[]` | |
| `customer_group` | `operator (in|not_in)`, `value[]` cgr ids | F14 |
| `loyalty` | `field (member_status|tier_id|balance_available|lifetime_points|points_expiring_within_days)`, `operator`, `value` | F20 read model |
| `segment` | `operator (in|not_in)`, `value[]` seg ids | DAG only |
| `rfm` | `operator (in|not_in)`, `value[]` rfm segments | |
| `device` | `field (device_type|has_push_device|push_platform|browser_locale|last_channel_id)`, `operator`, `value` | |
| `date_relative` | `attribute` (date/datetime: `customer.birth_date`, `customer.created_at`, `trait.first_order_at`, `custom.<key>`), `match (anniversary_within|anniversary_was_within|days_until|days_since)`, `operator?`, `value {amount, unit}` | e.g. birthday in next 7 days: `anniversary_within {7 day}` |
| `message_activity` | `action (received|opened_human|clicked|bounced|unsubscribed|converted)`, `performed`, `source {journey_id?, node_id?, broadcast_id?, template_id?, channel?}`, `count?`, `window` | |
| `journey` | `journey_id`, `state (active|completed|exited|converted|ever_entered)`, `window?` | |
| `group` | `op (and|or)`, `negate?`, `conditions[]` | |

#### 8.4.2 Operators

| Data type | Operators |
|---|---|
| string / enum | `eq, neq, in, not_in, contains, not_contains, starts_with, ends_with, is_set, is_not_set, matches_regex (≤ 200 chars, RE2)` |
| number / money | `eq, neq, gt, gte, lt, lte, between [a,b], is_set, is_not_set` (money compares in given currency; cross-currency uses reporting conversion) |
| boolean | `is_true, is_false, is_set, is_not_set` |
| date / datetime | `before, after, between, on (date), within_last {amount,unit}, not_within_last, within_next, is_set, is_not_set` |
| string_list | `contains_any, contains_all, not_contains_any, is_empty, is_not_empty` |
| json | `path_eq {path, value}`, `path_exists` |

`window`: `{type: relative, last: {amount, unit: minute|hour|day|week|month}}`, `{type: absolute, from, to}`, `{type: ever}` (= within retention for events). `value_ref` (journeys only): `"event.properties.product_id"`, `"trigger.<path>"`, `"enrollment.entered_at"`.

#### 8.4.3 Compilation & validation

```
compile(def):
  validate JSON schema; ids exist & same environment; segment refs acyclic (DFS)
  lookback = max(window) over event-based conditions; if lookback > retention ⇒ SEGMENT_LOOKBACK_EXCEEDS_RETENTION
  signals = set of dependency signals:
     attribute.custom.k → profile_attr:k ; attribute.customer.* → customer_updated
     event e → event:e ; order_aggregate/product_affinity(purchased) → order_events
     cart → checkout_events ; consent → consent ; loyalty → loyalty_events ; segment s → segment:s
     customer_group → group_membership ; message_activity → message_events ; device → visitor/device
  has_time_dependency = any(relative window, date_relative, days_since*, not_within_last, journey window)
  complexity = Σ leaf costs (event condition 5, product_affinity 8, others 1); > 200 ⇒ SEGMENT_TOO_COMPLEX
  emit set-query plan (SQL/columnar) + single-person predicate evaluator
```

### 8.5 Segment evaluation

```
# A. Incremental (real time) — runs on every person signal
on_signal(person, signal):                       # signal e.g. event:product_viewed, order_events, consent
  segs = dependency_index[env][signal]            # segments whose compiled.signals ∋ signal
  for s in topo_order(segs ∪ dependents(segs)):
     if s.kind != dynamic or s.status != ready: continue
     now_member = evaluate_person(s.compiled, person)   # bounded queries on person's data (< 20 ms p95)
     was = membership.is_current(s, person)
     if now_member and not was: enter(s, person, source=evaluation)
     if was and not now_member: exit(s, person)
  # enter/exit write segment_membership + outbox segment.entered/exited (same tx), update member_count async

# B. Scheduled recompute — time-dependent segments & reconciliation
every 15 min: for segments with has_time_dependency and refresh_mode=realtime: due if last_full_evaluated_at < now-1h
every 1 h:    refresh_mode=hourly ; nightly (03:00 store tz): all dynamic segments (reconciliation)
full_recompute(s):
  new_set = run set-query plan (chunked by customer id ranges of 50k, snapshot read)
  cur_set = current memberships
  for c in new_set − cur_set: enter(s, c)        # batched 1k per tx; events rate-limited 5k/s per env
  for c in cur_set − new_set: exit(s, c)
  s.member_count = |new_set|; reachable counts; last_full_evaluated_at = now; status = ready
  timeout 15 min ⇒ status error (keeps previous membership), alert staff, retry with backoff
```

- **Preview** (`segment.preview`): compiles, runs count query with sampling for > 1 M customers (± 2 % error, flagged `estimated`), returns 20 random sample profiles, reachable counts per channel, compile warnings; p95 < 3 s; result cached 60 s by definition hash.
- **`segment.is_member(customer_id, segment_ids[])`** (internal, F13): single indexed read of current memberships; < 5 ms p95.
- Static segments: add/remove write memberships directly (source manual/csv/api/journey) and emit events.

### 8.6 Journey triggers & entry

#### 8.6.1 `trigger_config` schemas

```json
// event
{ "type": "event", "event": "checkout.abandoned",
  "where": [ { "property": "total.amount", "operator": "gte", "value": "50.00" },
             { "property": "furthest_step", "operator": "in", "value": ["cart","contact","shipping","delivery"] } ],
  "channel_ids": [], "require_trusted": false, "audience_resolver": null }

// event with audience resolver (subject-level events, §8.6.2)
{ "type": "event", "event": "variant.back_in_stock", "audience_resolver": { "kind": "stock_notification_requests" },
  "where": [ { "property": "channel_id", "operator": "in", "value": ["chn_pl"] } ] }

// segment_entered / segment_exited
{ "type": "segment_entered", "segment_id": "seg_winback90", "include_current_members": false }

// date_attribute
{ "type": "date_attribute", "attribute": "customer.birth_date", "offset_days": -7, "time_of_day": "09:00",
  "recurrence": "yearly", "audience_segment_id": null }
// attribute may be: customer.birth_date | customer.created_at | trait.first_order_at | custom.<date key>
// recurrence: once | monthly | yearly ; offset_days −365..365

// recurring_schedule ("regular check-ups")
{ "type": "recurring_schedule", "every": { "amount": 30, "unit": "day" }, "anchor_date": "2027-01-04",
  "time_of_day": "10:00", "timezone_mode": "recipient", "audience_segment_id": "seg_active_subscribers",
  "per_person_min_interval_days": 30 }
// unit: day|week|month ; timezone_mode: recipient | store ; weekly may specify "weekdays":[1] (Mon)

// api
{ "type": "api", "payload_schema": { "properties": { "plan": {"type":"string"} } } }

// webhook (inbound)
{ "type": "webhook", "token_ref": "secret_ref://…", "hmac_secret_ref": null,
  "person_mapping": { "email": "$.customer.email", "external_reference": "$.customer.id" },
  "create_person": false, "payload_schema": {} }

// manual — no config; entries only via dashboard "Add people" or journey.enroll API
```

#### 8.6.2 Audience resolvers (subject-level triggers)

| Resolver | Trigger event | People returned | Context added |
|---|---|---|---|
| `stock_notification_requests` | `variant.back_in_stock` | F10 pending requests for variant × channel (FIFO by created_at); wave size = max(available_qty × 3, 50) per hour while in stock | `variant`, `product`, `stock_request_id` |
| `price_drop_interest` | `variant.price_changed` where new < old by ≥ `min_drop_percent` | customers with wishlist item of product/variant (F14) ∪ customers with ≥ `min_views` `product_viewed` in `view_window_days` ∪ active carts containing variant (F15) — excluding buyers of the variant in 30 d | `variant`, `product`, `old_price`, `new_price`, `prior_price_30d` (F07 Omnibus) |
| `carts_containing_variant` | `stock.updated` with `available_quantity ≤ threshold` | F15 active/abandoned checkouts (last activity ≤ `active_within_days`) containing the variant, with customer/email | `checkout`, `variant`, `available_quantity` |
| `promotion_audience` | `promotion.started` | members of the promotion's eligibility segments (or a chosen segment) | `promotion` |

Resolver fan-out is paginated (1 000 per page), throttled (5 000 enrollments/min per journey), and each resulting enrollment uses `concurrency_key` = subject id.

#### 8.6.3 Entry

```
on_trigger(journey, person?, trigger_ctx):            # trigger_ctx = {event|segment|date|schedule|payload, subject}
  v = journey.active_version
  if journey.status != active or outside [starts_at, ends_at]: return reject(inactive)
  if trigger is event and not match(v.trigger_config.where, trigger_ctx.event): return
  if trigger_ctx.event.occurred_at < now - 24h: return reject(backfilled)          # BR-F19-11
  persons = person ? [person] : resolve_audience(v.trigger_config.audience_resolver, trigger_ctx)
  for p in persons:
    if p is visitor and not journey.allow_anonymous: reject(anonymous); continue
    if p.is_suspected_bot: reject(bot); continue
    hist = enrollment_history(journey, p)            # across versions, excludes is_test
    if v.re_entry_policy == never and hist.any: reject(re_entry); continue
    if v.re_entry_policy == after_cooldown and hist.last_entered_at > now - cooldown: reject(re_entry); continue
    cval = render(v.concurrency_key, trigger_ctx) or ''
    active = find_active(journey, p, cval)
    if active:
       switch v.concurrency_conflict:
         skip:    reject(concurrency); continue
         merge:   append trigger_ctx.event to active.context.events (≤ 20); continue
         restart: exit(active, 'restart')
    if v.entry_filter and not evaluate(v.entry_filter, p, trigger_ctx): reject(entry_filter); continue
    if plan_limit_reached(journey_enrollments_month): reject(plan_limit); continue
    holdout = deterministic_hash(journey.id, p.id) % 10000 < journey.holdout_percent*100
    tx:
      e = insert journey_enrollment(status=active, current_node_id=start.next, context=build_context(trigger_ctx),
                                    is_holdout=holdout, goal_deadline_at = v.goal ? now + window : null)
      outbox journey.enrolled
      enqueue executor(e.id)
```

Holdout assignment is deterministic per (journey, person) so a person stays in the same group across re-entries.

#### 8.6.4 Date & recurring triggers

```
daily at 00:05 UTC per environment (date_attribute journeys):
  for each journey J (active, date_attribute):
    target local date D for each person = (anniversary of attribute) + offset_days      # BR-F19-62
    candidates = people whose anniversary-with-offset falls within [today-1, today+1] in any tz
    for p in candidates: schedule scheduled_wakeup(kind=date_trigger, journey=J, wake_at = local(D, time_of_day, tz(p)))
       (idempotent per (J, p, D))
  on wakeup: on_trigger(J, p, {date: D})

recurring_schedule:
  run times = anchor_date + k × every at time_of_day
  timezone_mode = store: one run wakeup at the store-tz time ⇒ enroll all audience members (batched)
  timezone_mode = recipient: at each run date schedule per-timezone wakeups (one per distinct tz among audience),
                  each enrolls the members of that tz at local time_of_day
  per_person_min_interval_days guards double-enrollment if the schedule is edited
```

#### 8.6.5 Exit conditions

```json
[ { "type": "event", "event": "order.created", "where": [] },
  { "type": "event", "event": "checkout.completed", "where": [ {"property":"checkout_id","operator":"eq","value_ref":"trigger.subject.id"} ] },
  { "type": "segment", "operator": "not_in", "value": ["seg_email_reachable"] },
  { "type": "attribute", "attribute": "custom.do_not_contact", "operator": "is_true" } ]
```
Evaluated: on matching events/segment changes for the person (event router keeps an index `journey_exit_signals[env][signal] → journeys`) and before each node.

#### 8.6.6 Goal

```json
{ "type": "event", "event": "order.created", "where": [], "window": { "amount": 7, "unit": "day" },
  "exit_on_conversion": true, "count_revenue": true }
```
`type`: `event` (incl. `order.created`, `order.paid`, custom events) | `segment_entered` | `segment_exited`. Revenue counted when the goal event is an order event (`total` in order currency + reporting conversion). Goal deadline sweeper exits nothing; it only closes the conversion window (`goal_deadline_at` passed ⇒ no conversion).

### 8.7 Journey graph & node catalog

#### 8.7.1 Graph schema

```json
{
  "schema_version": 1,
  "nodes": [
    { "id": "start", "type": "trigger", "name": "Checkout abandoned", "position": {"x": 0, "y": 0}, "config": {} },
    { "id": "n_wait1", "key": "wait_1h", "type": "delay", "name": "Wait 1 hour", "position": {"x":0,"y":140},
      "config": { "mode": "relative_to", "anchor": "event.data.last_activity_at", "duration": {"amount":1,"unit":"hour"} } },
    { "id": "n_mail1", "key": "email_1", "type": "send_email", "position": {"x":0,"y":280},
      "config": { "template_id": "tpl_cart1", "topic_id": "stp_promotions" } }
  ],
  "edges": [
    { "id": "e1", "from": "start", "port": "next", "to": "n_wait1" },
    { "id": "e2", "from": "n_wait1", "port": "next", "to": "n_mail1" }
  ],
  "notes": [ { "id": "s1", "text": "Coupon only for carts > 200 PLN", "position": {"x": 300, "y": 280} } ]
}
```
- `id`: `^[a-z0-9_]{1,40}$`, unique, stable across versions (migration key). `key`: human key used in Liquid (`journey.data.<key>`, `coupons.<key>`), unique, `^[a-z][a-z0-9_]{0,39}$`.
- Card positions moved by hand are kept in `journey.layout` (§5.10), by node id, not in the graph: published versions are immutable, so a graph position could only change through a new version. The canvas reads `journey.layout[id]`, else the node's own `position` (set through the API), else it lays the graph out itself; `layout: {}` means *automatic* and ignores `position`.
- Exactly one `trigger` node with id `start`. Each output port has ≤ 1 edge; a node may have many incoming edges (merge).

#### 8.7.2 Common node config

| Field | Applies | Description |
|---|---|---|
| `skip_if` | all action/message nodes | Condition list (segment grammar subset + `context.*` refs); true ⇒ skip to `next` (status skipped) |
| `on_failure` | action nodes | `continue` (default: take `failure` port if connected else `next`) \| `exit` \| `retry_then_continue` |
| `retry` | webhook, coupon, loyalty | `{max_attempts: 1..5, backoff: "exponential"}` |
| `on_subject_missing` | nodes using checkout/order/product context | `exit` \| `skip` |

#### 8.7.3 Node catalog

| Type | Ports | Config (JSON) | Execution semantics |
|---|---|---|---|
| `trigger` | `next` | — | Entry point |
| `send_email` | `next`, `not_sent`? | `{template_id, template_version: "latest_published"|int, sender_identity_id?, topic_id?, track_opens: true, track_clicks: true, utm: {..overrides}, send_mode: "send|draft_queue|dont_send", priority_bypass_caps: false, attachments: ["order_invoice"]?, wait_for_delivery: false}` | Creates `message` (queued) via send pipeline (§8.13); node succeeds on queue; `not_sent` taken if dropped synchronously (no address/consent) when connected; `draft_queue` requires staff approval within 72 h |
| `send_sms` | `next`, `not_sent`? | `{template_id, sender_identity_id?, topic_id?, short_links: true, send_mode}` | SMS length check (segments ≤ `max_segments`) |
| `send_push` | `next`, `not_sent`? | `{template_id, platforms: ["ios","android","web"], all_devices: true}` | One message per active device (max 5) |
| `send_in_app` | `next`, `not_sent`? | `{template_id, expires_after_hours: 168}` | Stored for storefront `inbox.list` |
| `send_whatsapp` | `next`, `not_sent`? | `{template_id}` | Requires WhatsApp opt-in (BR-F19-90) |
| `send_viber` | `next`, `not_sent`? | `{template_id, sender_identity_id?, topic_id?, ttl_seconds?: 86400 (override; 60–1 209 600), sms_fallback?: {template_id, sender_identity_id?}, send_mode}` | Free-form rich message (text, image, button); optional automatic SMS fallback when not on Viber or not delivered within TTL (BR-F19-92) |
| `webhook` | `success`, `failure` | `{method: "POST|PUT|PATCH|GET", url (Liquid), headers: {k: v|{secret_ref}}, body (Liquid JSON), timeout_ms: 10000, expected_status: [200..299], capture: {as: "crm", json_paths: {"tier": "$.data.tier"}}}` | Response JSON captured into `context.data.<key>.response` (≤ 64 KB) |
| `delay` | `next` | `{mode: "duration", duration: {amount, unit}}` \| `{mode: "until_time", at: "2027-01-04T09:00:00", timezone: "recipient|store"}` \| `{mode: "relative_to", anchor: "<path to datetime>", duration: {...}, if_past: "continue|skip_node"}` \| `{mode: "until_expression", expression: "{{ order | replenishment_due_at: 'replenishment_days', lead_days: 5 }}", if_nil: "exit|continue"}` | Creates wakeup; `time_scale` applies to test enrollments |
| `wait_until` | path keys + `timeout` | `{paths: [{key: "ordered", condition: {type: "event", event: "order.created", where: []}}, {key: "clicked", condition: {type: "message_activity", action: "clicked", source: {node_id: "n_mail1"}}}, {key: "vip", condition: {type: "segment", operator: "in", value: ["seg_vip"]}}], timeout: {amount: 3, unit: "day"}, evaluate_immediately: true}` | First matching path wins (ordered); event conditions match only events after node entry; timeout via wakeup |
| `time_window` | `next` | `{mode: "window|optimal", days: [1..7], start: "09:00", end: "20:00", timezone: "recipient|store", optimal_within_hours: 24}` | If now within window ⇒ continue; else wait to next window start (+ random 0–15 min jitter); `optimal` ⇒ next occurrence of `best_send_hour` within window & horizon |
| `condition` | `true`, `false` | `{conditions: SegmentGroup}` (all §8.4 types + `context` type `{path, operator, value}`) | Evaluated against current data |
| `multi_split` | branch keys + `else` | `{branches: [{key: "high", label: "Cart > 200", conditions: {...}}, …] (≤ 10)}` | First match wins |
| `random_split` | branch keys | `{branches: [{key: "a", percent: 50}, {key: "b", percent: 50}]}` (sum = 100) | Deterministic hash(enrollment.person, node_id) |
| `ab_split` | variant keys | `{variants: [{key: "a", percent: 50}, {key: "b", percent: 50}], metric: "click_rate|conversion_rate|revenue_per_recipient|human_open_rate", evaluate_message_nodes: ["n_mail_a","n_mail_b"], min_sample_per_variant: 500, decide_after_hours: 72, confidence: 0.95, auto_promote: true}` | Until decided: random by percents; after decision (§8.14.2 test) all new arrivals take the winner port; `winner` stored on journey_node_stat |
| `update_attribute` | `next` | `{operations: [{attribute: "custom.last_quiz", op: "set|unset|increment|append|remove", value: "{{ event.properties.result }}"}]}` (≤ 20) | Typed per definition; Liquid values cast; errors ⇒ failure |
| `customer_group` | `next` | `{action: "add|remove", customer_group_id}` | F14 static groups only |
| `tag` | `next` | `{action: "add|remove", tags: ["vip-2027"]}` | Updates `custom.tags` string_list |
| `static_segment` | `next` | `{action: "add|remove", segment_id}` | Static segments only |
| `issue_coupon` | `next`, `failure` | `{voucher_id (template), expires_in: {amount: 14, unit: "day"} | expires_at_expression, starts_at_expression?, prefix: "CART", value_override?: {type: "percentage|fixed", value}, min_spend_override?: {amount, currency}, channel_id_from: "trigger|customer_last_channel", min_days_between_codes?: 1–730}` | **MVP:** config `{voucher_id, validity_days, min_days_between_codes?}` and a third port `limited` (BR-F19-168). Calls F13 `voucher.issue_personal_code` with the idempotency key as `issue_reference` (BR-F19-59); output `context.coupons.<key> = {code, voucher_code_id, expires_at, value_display, starts_at}` |
| `loyalty_points` | `next`, `failure` | `{points: 100 (signed, ≠ 0, |p| ≤ 100000) | points_expression, note: "Review bonus", expires_in_days?}` | F20 `loyalty.points_adjust` (§2.2) |
| `notify_staff` | `next` | `{channel: "in_app|email|slack", kind: "notification|task", title (Liquid), body (Liquid), recipients: {user_ids, role_ids, emails}, slack_connection_id?, slack_channel?, task: {assignee_user_id?, due_in_hours: 24}, link: "customer|order|checkout"}` | F25 `staff_notification` / email (staff template) / Slack via F24 |
| `update_metadata` | `next` | `{target: "order|checkout|customer", visibility: "public|private", set: {"recovery_email_count": "{{ journey.messages_sent }}"}, unset: []}` | Keys must be under `automation.` namespace (`metadata.automation.*`) |
| `order_action` | `next`, `failure` | `{action: "cancel|add_note", reason: "unpaid_timeout", note: "…", notify_customer: true}` | Trusted trigger required; F18 ops |
| `track_event` | `next` | `{event: "winback_offer_sent", properties: {…Liquid}}` | Writes tracked_event (source journey, trusted) — can trigger other journeys (causation chain depth ≤ 5) |
| `exit` | — | `{reason_label?}` | Ends enrollment `exit_node` |

Message-node `send_mode`: `send` (default) | `draft_queue` (message created as `draft`, visible in Approvals queue; approve/reject per message or bulk) | `dont_send` (renders & records message as `dropped:skip_condition` — dry production test).

### 8.8 Executor

> **Engine (03 R-30):** the executor runs in `apps/worker` on Postgres: enrollments are claimed with leases and waits are `scheduled_wakeup` rows (§5.14). It sits behind the `JourneyExecutor` port (`start`, `signal`, `resume`, `exit`), so another engine can replace it without changing definitions, operations or screens.

**Rules that keep the engine replaceable** (user requirement 2026-12-22). They map one to one to Temporal: interpreter = workflow code, step handlers = activities, waits = timers, port calls = start and signal.

- **EP-1 Pure interpreter.** `decide(graph, state, input) → commands[]` (`run_step`, `wait_until`, `finish`) does no I/O, reads no clock and uses no randomness. The current time and step results are inputs. The same inputs always give the same commands.
- **EP-2 Steps are idempotent functions.** A step handler takes a JSON-serializable input with the key `enrollment:node:visit` and returns a JSON-serializable result. It knows nothing about leases, timers, queues or the loop that called it. Running it twice has one effect.
- **EP-3 The port is the only way in.** Triggers, operations, jobs and screens call `JourneyExecutor` (`start`, `signal`, `resume`, `exit`). Its types mention no table, transaction, queue or engine.
- **EP-4 Engine state is private.** Only the Postgres adapter reads or writes `scheduled_wakeup` and the lease columns.
- **EP-5 Business state is not engine state.** `journey_enrollment`, `journey_step_execution` and `journey_node_stat` are written by shared code that any adapter calls, and are all that operations and screens read. The "next step at" time shown to a merchant is a normal column there, not a read of `scheduled_wakeup`.
- **EP-6 Engine per enrollment.** `journey_enrollment.engine` (`postgres` now) records which executor runs it. A new engine takes new enrollments while running ones finish where they started, so a switch needs no migration of people in the middle of an automation.
- **EP-7 One contract test suite.** `journeyExecutorContract(makeExecutor)` covers start, duplicate start, wait, signal, pause and resume, exit, a crash before and after a step, and a repeated step. It runs against the Postgres adapter and an in-memory adapter that shares no code with it. An import check fails when anything outside the adapter imports its internals.

```
worker loop (horizontally scaled; partitioned by hash(enrollment_id)):
  e = claim(enrollment) with lease 60 s   # UPDATE … SET lease_owner, lease_expires_at WHERE lease free (optimistic)
  steps = 0
  while e.status == active and steps < 50:
     node = graph(e.version)[e.current_node_id]
     if exit_condition_matches(e): exit(e, exit_condition); break
     if journey paused: schedule wakeup at resume; break
     key = f"{e.id}:{node.id}:{visit_no}"
     exec = step_execution.get_or_start(key)        # unique; if succeeded → reuse outcome (idempotent replay)
     if exec.succeeded: port = exec.outcome_port
     else:
        result = NODE_HANDLERS[node.type].execute(e, node, ctx(e))   # may: succeed(port, output), wait(until|event),
                                                                      # retry(at), fail(error)
        persist exec + node stats (same tx as enrollment update)
        if result.wait: e.status = waiting; e.waiting_for = …; create wakeup / register event waiter; break
        if result.retry: create wakeup(kind=retry); e.status=waiting; break
        if result.fail: handle on_failure → port 'failure' | exit(e,'error') | e.status=failed; break-if-ended
        port = result.port
     edge = edges_from(node.id, port)
     if not edge: complete(e); break                 # end of path
     e.current_node_id = edge.to; e.step_count += 1; steps += 1
     if e.step_count > 1000: exit(e,'error', max_steps)
  release lease; if steps hit 50 and still active: re-enqueue (fairness)

wakeup dispatcher (cross-env):
  every 1 s: claim ≤ 1 000 pending wakeups with wake_at ≤ now (FOR UPDATE SKIP LOCKED), enqueue targets
event waiter router:
  on tracking.event.recorded / segment change for person P:
     for e in waiting enrollments of P with waiting_for.type ∈ {event, condition}: if path matches → resume(e, path)
     goals & exit conditions evaluated (index by signal)
```

- **Retries**: transient handler errors (F13/F20 unavailable, webhook 5xx/timeout, provider throttling) ⇒ backoff 1 min, 5 min, 30 min, 2 h, 6 h (≤ 5) then `on_failure`.
- **Rate limiting**: send nodes acquire tokens from (journey bucket `rate_limit_per_minute`) and (provider bucket); if unavailable, the message is created `queued` and the dispatcher drains FIFO — the journey continues immediately (node success = queued), except `wait_for_delivery = true`.
- **Ordering**: per enrollment strictly sequential (lease). Events for the same person are processed in order (01 §9 ordering per subject).
- **Throughput targets**: 2 000 node executions/s per region shard; wakeup lag p95 < 30 s; event-to-entry p95 < 10 s.

#### 8.8.1 Version migration on publish

```
publish(journey, draft, policy, unmapped):
  validate(draft) ⇒ errors abort
  tx: draft.status = published, published_at; old = journey.active_version; old.status = superseded
      journey.active_version_id = draft.id; draft_version_id = null
  async migrate(old → draft):
    for e in enrollments(old, status ∈ {active, waiting}):
      policy keep:     nothing (continue on old graph)
      policy exit_all: exit(e, 'version_migration')
      policy migrate:
        if draft.graph has node e.current_node_id with same type:
            e.journey_version_id = draft.id; keep wakeups (same node id); visit_no unchanged
            if delay node and duration changed: keep original wake_at (documented)
        else: unmapped == keep ? leave on old : exit(e, 'version_migration')
  superseded versions with zero active enrollments → archived (nightly)
```

### 8.9 Journey validation

Run on every draft save (async, < 1 s for 200 nodes) and blocking on publish. Errors block publish; warnings don't.

| Code | Severity | Rule |
|---|---|---|
| `JRN_NO_TRIGGER` | error | Missing/invalid trigger config |
| `JRN_TRIGGER_EVENT_UNKNOWN` | warning | Event name not in `event_definition` |
| `JRN_UNREACHABLE_NODE` | error | Node not reachable from `start` |
| `JRN_CYCLE` | error | Graph has a cycle |
| `JRN_PORT_REQUIRED` | error | `condition` true/false, `wait_until` timeout, `ab_split`/`random_split` branches unconnected |
| `JRN_DANGLING_PORT` | warning | Other unconnected ports (end of path). The dashboard shows it only with *Show technical details*: every flow ends somewhere |
| `JRN_NODE_LIMIT` | error | > 200 nodes / > 100 path length |
| `JRN_INVALID_CONFIG` | error | Node config fails schema (details: path) |
| `JRN_MISSING_TEMPLATE` / `JRN_TEMPLATE_NOT_PUBLISHED` / `JRN_TEMPLATE_CHANNEL_MISMATCH` | error | |
| `JRN_TEMPLATE_CONTEXT_MISSING` | error | Template requires object not provided by trigger (BR-F19-52) |
| `JRN_TOPIC_REQUIRED` | error | Marketing email/SMS/WhatsApp/Viber node without topic and no journey default |
| `JRN_SENDER_UNVERIFIED` | error | Chosen sender identity not verified (production) |
| `JRN_CHANNEL_NOT_CONFIGURED` | error | No active provider for node channel |
| `JRN_SPLIT_PERCENT_SUM` | error | Percentages ≠ 100 |
| `JRN_WAIT_TOO_LONG` | error | Delay/timeout > 365 d |
| `JRN_GOAL_WINDOW` | error | Goal window > 90 d |
| `JRN_SEGMENT_INVALID` | error | Referenced segment archived/missing |
| `JRN_COUPON_TEMPLATE_INVALID` | error | Voucher not template/inactive |
| `JRN_COUPON_MISSING` | error | An email shows a discount code that not every path to it has issued (BR-F19-172) |
| `JRN_COUPON_EXPIRES_EARLY` | warning | The waits between an `issue_coupon` step and a later email that shows its code are not at least 1 day shorter than `validity_days` |
| `JRN_LOYALTY_PROGRAM_INACTIVE` | error | loyalty node without active F20 program |
| `JRN_WEBHOOK_URL_INVALID` | error | Not https / private host |
| `JRN_ORDER_ACTION_UNTRUSTED` | error | order_action with untrusted (storefront) trigger |
| `JRN_PERMISSION_MISSING` | error | Publisher lacks permission for order_action/metadata nodes |
| `JRN_ANONYMOUS_EMAIL_NODE` | warning | allow_anonymous with email/SMS nodes |
| `JRN_NO_EXIT_ON_ORDER` | warning | Commerce recovery journey (checkout/browse trigger) without exit/goal on `order.created` |
| `JRN_NO_MESSAGE` | warning | No message node |
| `JRN_TRANSACTIONAL_PROMO` | warning | Transactional journey containing coupon/recommendation content |
| `JRN_ENTRY_FILTER_EXPENSIVE` | warning | Entry filter complexity > 100 |

### 8.10 Test, simulate, sandbox

| Tool | Behaviour |
|---|---|
| **Test send** (`journey.test_send` / `template.test_send`) | Renders a node's template with a chosen profile (or sample data set) and trigger payload; sends to ≤ 10 explicit test recipients (must be staff emails, allow-listed, or verified test phone numbers); subject prefixed `[TEST]`; message `is_test`, `source_type = test`; no caps/consent; links tracked but excluded from stats. |
| **Simulate** (`journey.simulate`) | Dry run with no side effects: input `{customer_id | profile_fixture, trigger_payload, assume: {events: [{name, at_offset}], segment_changes: [...]}, max_horizon_days}`; walks the graph with virtual time, evaluates conditions against current data + assumed events, resolves timers, renders each message (coupon codes replaced by `SIMULATED-XXXX`, webhook calls mocked with configurable response); output: ordered timeline `[{t_offset, node_id, type, decision, port, rendered?: {subject, preview_url}, warnings}]`. p95 < 5 s. |
| **Test enrollment** (`journey.test_enroll`) | Real enrollment for a test profile (`is_test_profile`) with `time_scale` (e.g. 1 h → 1 min = 1/60); sends real messages to the profile's address (allow-list applies in non-prod); excluded from stats/attribution/re-entry. |
| **Sandbox environments** | BR-F19-130; message log shows `sandbox_blocked` with full rendered preview so teams can QA content safely. |

### 8.11 Consent, preferences & unsubscribe

#### 8.11.1 Capture

```
consent.capture(customer, channel, topic_keys[] | null, source, consent_text, ip, user_agent, channel_id):
  address = customer.email (email) | customer.phone (sms/whatsapp/viber, E.164 validated) | n/a (push: device permission)
  if address missing: error CONSENT_ADDRESS_MISSING
  doi = topic.requires_double_opt_in or settings.double_opt_in[channel] applies to (address country | channel default_country)
  for each target (channel-level row + each topic row):
     old = current status
     new = doi ? pending_confirmation : subscribed
     if old == subscribed: continue                                       # idempotent
     upsert messaging_consent(status=new, source, consent_text, ip, ua, address_hash, consented_at = doi ? null : now)
     insert messaging_consent_event; outbox messaging.consent.changed {customer_id, channel, topic_id, topic_key, old_status, new_status, source}
  if doi: send notification consent.double_opt_in_confirmation (transactional) once per 24 h per address
          (link = signed token {customer, channel, topics, exp 7 d})
```

Confirmation link → `consent.confirm(token)` → all pending targets of that token → `subscribed`, `double_opt_in_confirmed_at = now`, source `double_opt_in`, proof stores click IP/UA.

#### 8.11.2 Unsubscribe & List-Unsubscribe (RFC 8058)

- Every marketing email carries headers:
  `List-Unsubscribe: <https://{tracking_host}/u/{token}>, <mailto:unsubscribe+{token}@{bounce_domain}>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. Transactional messages carry only the mailto variant if the provider requires it (configurable).
- `token` = base62(message_id ‖ HMAC-SHA256(env key, message_id ‖ "unsub"))[0..22].
- `POST /u/{token}` (one-click, no cookies, no confirmation page) ⇒ unsubscribe scope per BR-F19-76; respond 200 within 1 s.
- `GET /u/{token}` ⇒ hosted page: "You've been unsubscribed from *Promotions*" + "Manage preferences" + "Undo" (re-subscribe within 30 min without DOI). If `preference_center.mode = headless`, 302 to `{headless_url}?token={pref_token}&unsubscribed={topic_key}` after applying the unsubscribe.
- Mailto variant: inbound mail to `unsubscribe+{token}@…` processed by provider inbound webhook.
- SMS: STOP keywords (BR-F19-79); Viber: in-app block / unsubscribe reported by the provider (BR-F19-92); push: OS permission revoke detected via provider (`is_active = false`); in-app: n/a.

#### 8.11.3 Preference center

- Hosted page `https://{env_storefront_or_platform_domain}/preferences/{pref_token}` (token: customer_id + channel + expiry 90 d, HMAC; re-issued in every message) — branded (logo, accent, store name), localized per customer locale, lists **public topics per channel** with toggles + "Unsubscribe from all marketing emails" + SMS/WhatsApp/Viber toggles when phone known. Saving calls `preferences.update`.
- Headless: Storefront ops `preferences.get(token | customer token)`, `preferences.update` (§9.10).
- Opt-in from preference center for a channel that requires DOI ⇒ pending + confirmation email.

### 8.12 Templates, rendering & tracking

#### 8.12.1 Liquid reference

Engine: Liquid (Shopify dialect) in a sandbox — no filesystem includes (only `{% snippet %}`), loops ≤ 500 iterations total, render timeout 500 ms, output ≤ 512 KB, recursion depth 5. Strict variables off (missing ⇒ empty), `| default` encouraged; `{% abort_message 'reason' %}` stops the send (`aborted_by_template`).

**Objects**

| Object | Availability | Fields (selected) |
|---|---|---|
| `customer` | person is customer | `id, email, first_name, last_name, full_name, phone, locale, timezone, created_at, birth_date, is_guest, company_name, groups[] {id,name}, attributes.<key>, traits.<key>, default_shipping_address {city, country, …}, account_url` |
| `visitor` | anonymous enrollments | `id, locale, country, attributes.<key>` |
| `event` | event-triggered | `name, occurred_at, properties.<k>`; for domain triggers `event.data` = projected properties |
| `trigger` | API/webhook triggers | Raw payload |
| `journey` | journeys | `id, name, version, enrollment_id, entered_at, messages_sent, data.<node_key>.response`, `events[]` (merge policy), `vars.<k>` |
| `coupons.<node_key>` / `coupon` (last issued) | after issue_coupon | `code, expires_at, starts_at, value_display ("10 %", "20,00 zł"), min_spend` |
| `checkout` | checkout triggers / resolvers | `id, token, channel, currency, item_count, lines[] {product_name, variant_name, sku, quantity, unit_price, total, compare_at_price, image_url, product_url, attributes[] {name, value}, in_stock}, subtotal, discount_total, shipping_total, total, voucher_codes[], recovery_url, last_activity_at, furthest_step, payment_failed (bool)` |
| `order` | order/fulfillment/return/payment triggers | `id, number, created_at, status, channel, currency, lines[] {…, fulfilled_quantity, image_url, product_url, review_url}, subtotal, discounts[] {name, amount}, shipping_total, tax_total, total, paid_total, balance_due, payment_method {type, brand, last4}, bank_transfer {account_name, iban, bic, reference, due_on}, shipping_address, billing_address, delivery_method {name, pickup_point?}, customer_note, status_url, invoice_url, reorder_url, is_first_order` |
| `fulfillment` | fulfillment triggers | `number, status, carrier, tracking_number, tracking_url, shipped_at, estimated_delivery_on, lines[], pickup {warehouse_name, address, opening_hours, code}` |
| `return` | return triggers | `number, status, lines[], resolution, label_url, instructions` |
| `refund` | refund trigger | `amount, lines[], shipping_refunded, method, reason` |
| `product` / `variant` | product-level triggers & loops | `id, name, url, image_url, price, compare_at_price, prior_price_30d, in_stock, available_quantity, rating {avg,count}, brand, category, attributes.<slug>` |
| `products` | price-drop merge | list of `product` with `old_price`, `new_price` |
| `gift_card` | gift card notifications | `code (full only in delivery notification), last4, balance, initial_balance, currency, expires_on, sender_name, message, redeem_url` |
| `loyalty` | F20 member | F20 summary object (`balance_available`, `tier.name`, `next_tier.remaining`, `points_expiring_next`, `referral.url`, `rewards_available[]`, `earn_preview.review_points`, `program.points_name`) |
| `promotion` | broadcast with promotion / promotion triggers | `name, description, starts_at, ends_at, url` |
| `store` | always | `name, legal_name, url, logo_url, support_email, phone, address (one-line), social {instagram, facebook, tiktok, …}, slug` |
| `channel` | always (person's/trigger channel) | `name, currency, storefront_url, default_locale` |
| `links` | always | `unsubscribe_url, preferences_url, view_in_browser_url, account_url, review_url(order_line)`, `survey_url(survey_key, score)` |
| `message` | always | `id, channel, subject` |
| `now` | always | datetime |

**Filters** (beyond standard Liquid): `money` (`{{ order.total | money }}` → `1 234,50 zł` per locale & currency decimals), `money_without_currency`, `money_amount` (raw), `date: 'short'|'long'|'%d.%m.%Y'` (person tz, locale month names), `in_timezone: 'Europe/Warsaw'`, `days_until`, `days_since`, `next_anniversary` (next occurrence of a date), `plus_days: n`, `minus_days: n`, `end_of_day`, `start_of_day`, `image_url: '<preset>'` (F09 `image_transform_preset`), `product_url`, `utm: 'campaign_slug'`, `short_link` (SMS), `t: 'key'` (template-level translation strings), `pluralize: 'item', 'items'` (CLDR plural rules), `json`, `escape_once`, `truncate_words`, `first_name_or: 'there'`, `percent`, `replenishment_due_at: '<attribute>', lead_days: N`, `hash_md5` (for gravatar), `mask: 4`.

**Tags**: standard (`if/elsif/else/unless/case/for/assign/capture/comment/raw/cycle`), `{% snippet 'key' %}`, `{% abort_message 'reason' %}`, and:

```liquid
{% recommendations placement:'email_cross_sell' for: order limit:4 %}
  <a href="{{ product.url | utm: 'cross_sell' }}"><img src="{{ product.image_url | image_url: 'email_300' }}" alt="{{ product.name | escape }}"></a>
  {{ product.name }} – {{ product.price | money }}
{% empty %}
  {% comment %} nothing to recommend {% endcomment %}
{% endrecommendations %}
```
- `for:` accepts `order | checkout | product | products | customer`; context product ids derived accordingly; already purchased/carted items excluded.
- Calls F11 `recommendation.get_for_message` (timeout 2 s; cached per (message batch, placement, context hash) for broadcasts); on timeout uses placement fallback; if empty renders `{% empty %}` branch; each rendered product link carries `rec=<placement_key>` so clicks produce F11 `recommendation_event` (impression on delivery, click on click).

#### 8.12.2 Email builder block catalog

Visual content = block tree compiled to responsive HTML (MJML-equivalent, max width 600 px, mobile stacking, dark-mode meta, bulletproof buttons, Outlook fallbacks). Every block: `{id, type, props, style: {padding, background, align, font…}, visibility: {condition: "<liquid boolean expr>", devices: ["desktop","mobile"], locales: []}}`.

| Block | Props | Notes |
|---|---|---|
| `section` | `columns: [ {width_percent, blocks[]} ] (1–4)`, `background_image_asset_id`, `stack_on_mobile` | Container |
| `header` | `logo_asset_id (default store logo)`, `link`, `nav_links[] (≤ 4)` | |
| `heading` | `text (Liquid)`, `level 1–3` | |
| `text` | `rich_text (EditorJS blocks, Liquid inline)` | |
| `image` | `asset_id | url (Liquid)`, `alt (required)`, `link`, `width` | Missing alt ⇒ lint error |
| `button` | `label`, `url (Liquid)`, `full_width`, `color`, `radius` | |
| `divider` / `spacer` | `height`, `color` | |
| `social` | `networks[] {network, url}` (default from store settings) | |
| `video` | `url`, `thumbnail_asset_id` | Thumbnail + play overlay linking out |
| `html` | `html (Liquid)` | Code escape hatch (sanitized: no scripts/forms) |
| `product` | `source: "static" {product_id} | "context" {path: "product"}`, `show_price`, `show_compare_at`, `show_rating`, `cta_label` | |
| `product_grid` | `source: static {product_ids[]} | collection {collection_id, sort} | recommendations {placement_key, for} | context {path: "products"|"checkout.lines"|"order.lines"}`, `columns 1–3`, `limit ≤ 12`, `show_price`, `cta_label` | Out-of-stock items hidden by default |
| `cart_lines` | `show_images`, `show_variant`, `show_totals`, `cta_label ("Return to cart")` → `checkout.recovery_url` | Requires `checkout` |
| `order_summary` | `show_images`, `show_addresses`, `show_payment`, `show_discounts` | Requires `order` |
| `shipment_tracking` | `show_lines`, `cta_label` | Requires `fulfillment` |
| `coupon` | `source: node_key | static_code`, `title`, `show_expiry`, `show_min_spend`, `style: ticket|box` | |
| `recommendations` | `placement_key`, `for`, `limit`, `columns` | Wraps the Liquid tag |
| `loyalty_balance` | `show_tier`, `show_next_tier_progress`, `show_expiring`, `cta_label` | Requires F20 active |
| `review_request` | `lines_source: order.lines`, `star_links: true` | Each star links to `links.review_url` with rating preset |
| `survey` | `survey_key`, `scale: nps_0_10 | csat_1_5`, `labels {low, high}` | Links → `links.survey_url` (records `survey_responded`) |
| `countdown_text` | `target (Liquid datetime)`, `format` | Static text ("ends in 2 days") computed at render |
| `conditional` | `condition (Liquid)`, `blocks[]`, `else_blocks[]` | |
| `footer` | `show_address (required marketing)`, `show_unsubscribe (required marketing)`, `show_preferences`, `legal_text (Liquid)` | Lint enforces for marketing |

Global styles per template: font family (web-safe + Google fallback), base color, link color, button style, background; saved as **theme** in the layout template.

#### 8.12.3 Open tracking

- 1×1 transparent GIF `https://{tracking_host}/o/{token}.gif` appended before `</body>` when `track_opens`.
- Machine-open detection: request from Apple MPP proxy ranges or `Mozilla/5.0` with no further UA detail within known proxy ASNs, Gmail image proxy prefetch < 2 s after `delivered`, or provider flags ⇒ `is_machine_open = true`.
- UI shows "Opens (all)" and "Human opens"; open rate defaults to human; Apple MPP share shown.

#### 8.12.4 Link tracking & UTM

```
rewrite(html, message):
  for (i, a) in enumerate(anchors with http(s) href, excluding unsubscribe/preferences/data-notrack/mailto/tel):
     url = append_utm(a.href, render(settings.utm_defaults ⊕ node.utm overrides))   # only missing params
     url = add_param(url, "mtk", message_token(message.id))                         # storefront identify-by-link
     message.tracked_links.append({i, url, label: text(a), block_id})
     a.href = f"https://{tracking_host}/c/{token(message.id, i)}"
click(token):
  m, i = verify(token); url = m.tracked_links[i].url
  record message_event clicked (bot detection BR-F19-87); update first_clicked_at; tracked_event `email_link_clicked`? (no: message_event only)
  302 → url    (unknown/invalid token ⇒ 302 → store.url)
```
- `mtk` lets the storefront call `events.identify({anonymous_id, message_token})` ⇒ visitor linked `unverified` to the recipient (cross-device recovery & attribution for anonymous sessions), and checkout recovery URLs restore the exact checkout via F15 `recovery_token`.
- Click-tracking domain: `messaging_channel_config.tracking_domain` (CNAME → platform; TLS auto-provisioned) else platform shared domain `t.<platform-domain>`.

#### 8.12.5 Provider routing

```
route(message):
  configs = active messaging_channel_config of message.channel
  prefer purpose == message.message_class, else purpose == all
  if message.sender_identity.channel_config_id: use it
  else default of best purpose; if none ⇒ drop channel_not_configured
  sms: choose sender_identity whose countries ∋ recipient country, else default
  failover: if primary status = error for > 5 min and a secondary config (same channel, purpose) exists ⇒ use secondary
```

#### 8.12.6 Provider adapter contract (implemented via F24 connectors)

| Capability | Input | Output |
|---|---|---|
| `send` | `{channel, from, to, reply_to, subject, html, text, headers, attachments[], tags {message_id, env}, sms {body, sender}, push {token, title, body, data, image, ttl}, whatsapp {template, language, params}, viber {sender, message_type: transactional|promotional, type, text, image_url, button {label, url}, ttl_seconds}}` | `{provider_message_id, accepted: bool, error {code, transient: bool, message}}` |
| `parse_webhook` | provider HTTP request | `[{provider_message_id, event_type (normalised), occurred_at, bounce_type, bounce_code, url, user_agent, ip, provider_event_id, raw}]` |
| `verify_webhook` | request + secret | bool |
| `domain_records` (email) | domain | Required DNS records (DKIM CNAMEs/TXT, return-path) |
| `health_check` | — | ok / error |

Bounce classification: SMTP 5.1.x/5.4.x/5.5.x user unknown / no such domain ⇒ hard; 4.x.x and 5.2.2 mailbox full ⇒ soft; 5.7.1 policy/block ⇒ `block` (no suppression, alert if > 2 % in 1 h); provider "suppressed globally" ⇒ `provider_global`.

### 8.13 Send pipeline & eligibility

```
send(request):   # request from journey node / broadcast / notification / API
  m = insert message(status=queued, idempotency_key)  ON CONFLICT DO NOTHING → return existing
  if m.scheduled_for > now: status scheduled
dispatcher (per provider shard):
  m = next queued (scheduled_for ≤ now) ordered by priority desc, queued_at
  if now - m.queued_at > 24h: expire(m); continue
  r = check_eligibility(m)
  if r.drop: m.status = dropped, drop_reason = r.reason; message_event dropped; notify journey (not_sent) ; continue
  if r.defer_until: m.status = scheduled, scheduled_for = r.defer_until; continue
  content = render(m)                       # Liquid + blocks; errors ⇒ drop render_error / aborted_by_template
  if not token_bucket(provider).take(): requeue in 1s; continue
  res = adapter.send(...)
  res.accepted ⇒ status sent, sent_at, provider_message_id, meter usage (F03 emails/sms/push)
  res.error.transient ⇒ attempts++ (BR-F19-89 backoff) ; permanent ⇒ failed (+ suppression invalid_address when applicable)

check_eligibility(m):
  if env.type != production and not allowlisted(m.to_address): return drop(sandbox_blocked)
  if m.class == marketing and settings.is_marketing_paused: return drop(marketing_paused)
  person = load(m.customer_id/visitor_id); if missing/erased: return drop(person_deleted)
  addr = resolve_address(m)  # current email/phone/devices; missing ⇒ drop(no_address); invalid syntax ⇒ drop(invalid_address)
  s = suppression(channel, hash(addr)); if s.active and (s.scope == all or m.class == marketing): return drop(suppressed)
  if m.channel == whatsapp and not consent(person, whatsapp) : return drop(no_consent)
  if m.class == marketing:
     if not consent_ok(person, m.channel, m.topic): return drop(no_consent)          # BR-F19-72/73
     if profile.engagement_status == sunset and settings.sunset_policy.enabled: return drop(sunset)
     if not bypass(m): for p in active caps applicable(m):
          n = count marketing messages (person, p.channel|any, window) with status ∈ counted statuses, excluding m
          if n ≥ p.max_messages:
             if p.on_exceed == delay: t = oldest_in_window + p.window; if t - now ≤ 24h: return defer(t)
             return drop(frequency_cap)
  if m.channel in quiet_hours channels and (m.class == marketing or not node.ignore_quiet_hours):
     if local_now(person) in quiet window: return defer(end_of_window + jitter(0..15min))
  if sender identity not verified: fallback default verified or drop(sender_unverified)
  return ok
```

Viber SMS fallback (BR-F19-92), in the delivery-webhook handler and a TTL sweeper:
```
on viber message m: (failed with RECIPIENT_NOT_ON_VIBER) or (status == sent and now > sent_at + ttl_seconds and no delivered/read):
  if m.sms_fallback and no message with fallback_of_message_id = m.id:
     send({channel: sms, template: m.sms_fallback.template_id, class: m.class, topic: m.topic,
           fallback_of_message_id: m.id, idempotency_key: m.idempotency_key + ":sms", source: m.source})
```
Journey nodes do not wait for the fallback; analytics report Viber and SMS separately, with a "delivered via fallback" count on the Viber node.

Caps counting uses a per-person rolling counter cache (sorted set of send timestamps per channel, TTL = max window) updated at queue time and on drop/expire, so cap checks are O(log n).

### 8.14 Broadcast execution

#### 8.14.1 Sending

```
start(broadcast):
  snapshot = evaluate(include segments) − evaluate(exclude segments) ∩ filter    # customers
  write snapshot to transient store (customer ids), recipient_count
  if ab_test: test_set = random(test_percent of snapshot) split by variant weights; rest = holdback for winner
  waves = [test variants...] or [all]
  for wave: for each recipient (paged 1k):
      t = send_mode == recipient_timezone ? local_time(send_at wall clock, tz(person)) per BR-F19-121 : now
      send(message(source broadcast, variant, scheduled_for = t, idempotency bct:{id}:{customer}:{wave}))
  throttle: dispatcher honours broadcast.throttle_per_minute
  ab_test: schedule wakeup(broadcast, kind=broadcast_slot, payload {decide_winner}) at test_start + wait_hours
```

#### 8.14.2 A/B test (broadcast and journey `ab_split`)

```json
{ "variants": [ {"key":"a","template_version_id":"…","subject_override":null,"weight":50},
                {"key":"b","template_version_id":"…","subject_override":"Last chance: {{ promotion.name }}","weight":50} ],
  "test_percent": 20, "metric": "click_rate", "wait_hours": 4, "winner_key": null, "decided_at": null,
  "decision": {"method": "two_proportion_z", "p_value": null, "lift": null} }
```
```
decide(test):
  for v: rate_v = metric(v)   # click_rate = unique non-bot clicks / delivered ; human_open_rate excludes machine opens;
                              # conversion_rate = attributed orders / delivered ; revenue_per_recipient
  best = argmax rate; second = runner-up
  p = two_proportion_z(best, second)  (revenue uses Welch t-test)
  winner = best (if p ≥ 1-confidence for journeys with auto_promote=false ⇒ mark "inconclusive", keep split)
  broadcasts always pick best (tie ⇒ 'a'); record decision; send remainder with winner
```

#### 8.14.3 Follow-ups

```json
[ { "key": "resend_non_openers", "after_hours": 48, "audience": "not_opened_human|not_clicked|clicked_not_purchased|all",
    "exclude_purchasers_since_send": true, "subject_override": "Did you miss this? {{ promotion.name }}",
    "template_version_id": null },
  { "key": "last_chance", "anchor": "promotion_end", "offset_hours": -24, "audience": "clicked_not_purchased" } ]
```
Follow-up waves are separate idempotency waves; recipients = original recipients with status delivered filtered by audience at wave time.

### 8.15 Prebuilt journey recipes

#### 8.15.0 Ready-made automations in the campaigns MVP

The four MVP automations are reduced settings of R1, R4, R6 and R10. They use only the MVP triggers and nodes (§1.4). The full recipes below are built with F19.21 part 2 and F19.22.

| On screen | Recipe key | Trigger | Default steps | Exit conditions | Re-entry |
|---|---|---|---|---|---|
| Abandoned cart | `abandoned_cart` | `checkout.abandoned`, any step, with an email address | Email → wait 1 day → discount code → email → wait 5 days → last email (details below) | `order.created`; cart empty | after 7 days |
| Welcome new subscribers | `welcome_series` | `messaging.consent.changed` to subscribed, `channel = email` | Email, optional code → wait 3 days → email | unsubscribed | never |
| After a purchase | `post_purchase_thank_you` | `order.fulfillment.delivered` | Wait 3 days → thank you and care tips | order cancelled or returned | always, once per order |
| Win back customers | `win_back` | `segment_entered` of the audience "ordered before, but not in the last 90 days" | Email → wait 7 days → email, optional code | `order.created` | after 180 days |

- R1 and R2 are one automation until `checkout.abandoned` carries `furthest_step` (03 C-02). The first email goes out as soon as the event arrives: the channel's abandonment threshold is already the wait (BR-F19-171).
- *After a purchase* starts only when a delivery is recorded, by tracking or by staff (`fulfillment.mark_delivered`). The setup screen says so.
- *Win back* uses the daily comparison of F19.5 part 1, not the membership engine.
- These are marketing emails and go only to people who agreed. Whether a cart reminder may be sent without consent in Bosnia and Herzegovina is part of the legal review (90 §K8).
- Seeded emails exist in `en`, `bs`, `hr` and `sr` (Latin script).
- The default publish policy is `keep` (BR-F19-165), not `migrate` as in §8.15.1.

**Abandoned cart, default flow** (decided 2026-12-22)

```
start (checkout.abandoned, 15 min after the last activity by default)
 → m1  send_email "You left something behind"                      no discount
 → d1  delay 1 day
 → k1  issue_coupon {validity_days: 7, min_days_between_codes: 90}
      next              → m2  send_email "Here's 10 % off your cart"
                        → d2  delay 5 days
                        → m3  send_email "Your 10 % code expires on {date}"
      limited, failure  → m2b send_email "Your cart is still here"
                        → d2b delay 5 days
                        → m3b send_email "Still thinking it over?"
```

- The first email has no discount: some shoppers were only distracted and buy at full price.
- The last email is about the code expiring, not about the cart being deleted. Cart lifetime stays at the F15 defaults (60 days for a guest with an email address, 90 for a customer) and the emails never state a deletion date.
- Setup form: wait before the first email (15 minutes by default), the two waits, texts, discount on/off with value (10 %), validity (7 days) and "at most one code per customer every [90] days". With the discount off, only the `m2b` path is compiled.
- When no voucher is chosen, the setup creates one of 10 % with personal codes (needs `discounts:write`).

#### 8.15.1 Framework

- The recipe catalog is **code-defined and versioned** (global, not a table): `{key, name, category, description, single_instance, requires: [modules/conditions], settings_schema, default_settings, compile(settings, env) → {journey fields, version: {trigger_config, entry_filter, re_entry, concurrency, exit_conditions, goal, graph}}, seed_templates[], supersedes_notifications[]}`.
- `journey.create_from_recipe {recipe_key, settings}` compiles a **draft** journey with `recipe_key`, `recipe_version`, `recipe_settings` and seeds templates (copied into the environment as normal `message_template`s named after what they are for in the environment's default language, e.g. *Cart reminder*, the same name on the cards, in the setup and in the email list; editable, all environment locales from the platform's translated defaults where available: en, pl, de, fr, es, it, nl, cs; others fall back to `en`).
- Editing settings recompiles the draft graph (node ids are stable per recipe so migrations map 1:1). Publishing follows §8.8.1 (default policy `migrate`).
- "Customize in canvas" ⇒ `is_recipe_detached = true` (BR-F19-67).
- Upgrading a recipe version (platform ships R1 v2) is offered, never automatic.
- Common defaults unless stated: `message_class = marketing`, topic `promotions`, holdout 0 % (UI recommends 5–10 %), email channel, optional SMS step shown only when an SMS provider is configured, `time_window` 08:00–21:00 recipient tz before every SMS, link UTMs `utm_campaign = <recipe_key>`.
- Single-instance recipes (only one active journey per environment): 1, 2, 3, 4, 8, 12, 13, 14, 15, 16, 17, 20, 21, 23. Multi-instance: 5, 6, 7, 9, 10, 11, 18, 19, 22.

| # | Recipe key | Category | Trigger | Channels | Requires |
|---|---|---|---|---|---|
| 1 | `abandoned_cart` | Recovery | `checkout.abandoned` (pre-payment) | email, sms? | F15 |
| 2 | `abandoned_checkout` | Recovery | `checkout.abandoned` (payment step) | email, sms? | F15 |
| 3 | `browse_abandonment` | Recovery | `product_viewed` | email | tracking |
| 4 | `welcome_series` | Onboarding | consent newsletter / signup | email | |
| 5 | `first_purchase_nudge` | Onboarding | segment entered | email, sms? | |
| 6 | `post_purchase_thank_you` | Retention | `order.paid` | email | |
| 7 | `cross_sell_follow_up` | Retention | `order.fulfillment.delivered` | email | F11 |
| 8 | `review_request` | Retention | `order.fulfillment.delivered` | email | F14 reviews |
| 9 | `replenishment_reminder` | Retention | `order.fulfillment.delivered` | email, sms? | attribute `replenishment_days` |
| 10 | `win_back` | Retention | segment entered | email, sms? | |
| 11 | `regular_check_up` | Retention | recurring schedule | email | + staff digest |
| 12 | `birthday` | Loyalty | date attribute | email, sms? | birth_date |
| 13 | `tier_upgrade` | Loyalty | `loyalty.tier_changed` | email | F20 |
| 14 | `back_in_stock` | Operations | `variant.back_in_stock` + resolver | email, sms?, push? | F10 |
| 15 | `price_drop` | Retention | `variant.price_changed` + resolver | email, push? | F07 |
| 16 | `low_stock_cart` | Recovery | `stock.updated` + resolver | email | F10/F15 |
| 17 | `points_expiring` | Loyalty | `loyalty.points_expiring` | email | F20 |
| 18 | `referral_nudge` | Loyalty | `review.published` / `survey_responded` | email | F20 referrals |
| 19 | `nps_survey` | Feedback | `order.fulfillment.delivered` | email | |
| 20 | `sunset_unengaged` | Hygiene | segment entered | email | |
| 21 | `unpaid_order_reminder` | Operations | `order.created` (bank transfer) | email | F16/F18 |
| 22 | `promotion_launch` | Campaign | broadcast (+ follow-ups) | email, sms? | F13 |
| 23 | `gift_card_balance_reminder` | Operations | `gift_card.issued` / `gift_card.expiring` | email | F13 |

#### R1 — Abandoned cart (`abandoned_cart`)

| Item | Specification |
|---|---|
| Trigger | `checkout.abandoned` where `furthest_step ∈ {cart, contact, shipping, delivery}` and `item_count ≥ 1` and (`customer_id` or `email`) present |
| Entry filter | email reachable for topic `promotions` OR SMS reachable; not in segment `settings.exclude_segment_ids`; checkout total ≥ `min_cart_value` |
| Concurrency | `concurrency_key = null` (per person), conflict `restart` (newer cart replaces older) |
| Re-entry | `after_cooldown` `settings.cooldown_hours` (default 24 h) |
| Exit | `order.created` (any); `checkout.completed` for trigger checkout; checkout emptied (`checkout.updated` with `item_count = 0`); consent lost |
| Goal | `order.created` within 7 d, exit on conversion, count revenue |
| Holdout | `settings.holdout_percent` (default 0, recommended 5) |

Flow (node ids stable):
```
start
 → d1   delay relative_to event.data.last_activity_at + {first_delay=1h} (if_past: continue)
 → c1   condition: checkout still active ∧ item_count ≥ 1         (false → end)
 → m1   send_email "cart_reminder_1" (cart_lines block, recovery CTA)  [+ optional sms_1 after time_window if settings.sms_enabled]
 → d2   delay {second_delay=23h}  (≈ 24 h after abandonment)
 → m2   send_email "cart_reminder_2" (cart lines + {% recommendations placement:'email_cart_recovery' for: checkout limit:4 %}, social proof: product rating)
 → d3   delay {third_delay=48h}   (≈ 72 h)
 → s1   multi_split: high = checkout.total ≥ settings.coupon_min_cart_value ∧ coupon_enabled
                     ∧ NOT (customer.traits.discount_affinity ≥ 0.8 ∧ settings.skip_discount_hunters)
         high → k1 issue_coupon {voucher_id: settings.coupon_voucher_id, expires_in: 48h, prefix: "CART"}
                     → m3a send_email "cart_reminder_3_coupon" (coupon block, expiry countdown)
         else → m3b send_email "cart_reminder_3" (last reminder, no discount, "items selling fast" if any line in_stock ≤ 5)
 → end
```
Coupon logic: unique, single-use, bound to the customer's email, value from template voucher (default 10 %), min spend = cart subtotal × 0.8 rounded down; applies to the recovered checkout via `recovery_url?voucher={{ coupon.code }}` (F15 auto-apply param).
Copy outline: (1) "You left something behind" — cart lines, single CTA "Return to your cart", reassurance (free returns, shipping threshold). (2) "Still thinking it over?" — cart + recommendations + reviews. (3a) "A little something to help you decide: 10 % off, 48 h". (3b) "Your cart expires soon".
Cross-device: CTA = `checkout.recovery_url` (F15 token restores exact checkout on any device; link `mtk` identifies the visitor).
KPIs: enrollments, emails sent/opened/clicked, recovered orders (goal conversions), recovery rate (conversions / enrollments), attributed revenue, revenue per recipient, coupon redemption rate, holdout lift.
Recipe settings: `first_delay` (15 min–24 h, default 1 h; must be ≥ channel abandonment threshold), `second_delay` (1–72 h, 23 h), `third_delay` (1–120 h, 48 h), `min_cart_value` (money, default 0), `coupon_enabled` (true), `coupon_voucher_id` (template voucher picker; "Create default 10 % template" shortcut), `coupon_min_cart_value` (money, default 200.00 in channel currency; per-channel map), `skip_discount_hunters` (true), `sms_enabled` (false), `exclude_segment_ids`, `cooldown_hours` (24), `holdout_percent`.

Compiled graph JSON (abridged to first nodes; all recipes compile to this schema):
```json
{ "schema_version": 1,
  "nodes": [
    {"id":"start","type":"trigger","position":{"x":0,"y":0},"config":{}},
    {"id":"d1","key":"wait_first","type":"delay","position":{"x":0,"y":120},
     "config":{"mode":"relative_to","anchor":"event.data.last_activity_at","duration":{"amount":1,"unit":"hour"},"if_past":"continue"}},
    {"id":"c1","key":"cart_open","type":"condition","position":{"x":0,"y":240},
     "config":{"conditions":{"type":"group","op":"and","conditions":[
        {"type":"context","path":"checkout.status","operator":"eq","value":"active"},
        {"type":"context","path":"checkout.item_count","operator":"gte","value":1}]}}},
    {"id":"m1","key":"email_1","type":"send_email","position":{"x":0,"y":360},
     "config":{"template_id":"tpl_cart_1","topic_id":"stp_promotions","track_clicks":true,"on_subject_missing":"exit"}},
    {"id":"d2","key":"wait_second","type":"delay","position":{"x":0,"y":480},"config":{"mode":"duration","duration":{"amount":23,"unit":"hour"}}},
    {"id":"m2","key":"email_2","type":"send_email","position":{"x":0,"y":600},"config":{"template_id":"tpl_cart_2","topic_id":"stp_promotions"}},
    {"id":"d3","key":"wait_third","type":"delay","position":{"x":0,"y":720},"config":{"mode":"duration","duration":{"amount":48,"unit":"hour"}}},
    {"id":"s1","key":"value_split","type":"multi_split","position":{"x":0,"y":840},
     "config":{"branches":[{"key":"high","label":"Cart ≥ 200","conditions":{"type":"group","op":"and","conditions":[
        {"type":"context","path":"checkout.total","operator":"gte","value":"200.00"},
        {"type":"attribute","attribute":"trait.discount_affinity","operator":"lt","value":0.8}]}}]}},
    {"id":"k1","key":"cart_coupon","type":"issue_coupon","position":{"x":-200,"y":960},
     "config":{"voucher_id":"vch_cart10","expires_in":{"amount":48,"unit":"hour"},"prefix":"CART"}},
    {"id":"m3a","key":"email_3_coupon","type":"send_email","position":{"x":-200,"y":1080},"config":{"template_id":"tpl_cart_3c","topic_id":"stp_promotions"}},
    {"id":"m3b","key":"email_3","type":"send_email","position":{"x":200,"y":960},"config":{"template_id":"tpl_cart_3","topic_id":"stp_promotions"}}
  ],
  "edges": [
    {"id":"e1","from":"start","port":"next","to":"d1"},{"id":"e2","from":"d1","port":"next","to":"c1"},
    {"id":"e3","from":"c1","port":"true","to":"m1"},{"id":"e4","from":"m1","port":"next","to":"d2"},
    {"id":"e5","from":"d2","port":"next","to":"m2"},{"id":"e6","from":"m2","port":"next","to":"d3"},
    {"id":"e7","from":"d3","port":"next","to":"s1"},{"id":"e8","from":"s1","port":"high","to":"k1"},
    {"id":"e9","from":"k1","port":"next","to":"m3a"},{"id":"e10","from":"s1","port":"else","to":"m3b"},
    {"id":"e11","from":"k1","port":"failure","to":"m3b"}
  ] }
```
(`c1` false port intentionally unconnected = end; validator exception for recipe-generated graphs is not needed because `condition` ports require explicit connection — the compiled graph connects `c1.false` to an `exit` node `x1`; omitted above for brevity.)

Template excerpt (`tpl_cart_1`, code view of the cart block):
```liquid
{% if checkout.item_count == 0 %}{% abort_message 'empty cart' %}{% endif %}
<h1>{{ customer.first_name | first_name_or: 'Hi' }}, your cart is waiting</h1>
{% for line in checkout.lines limit: 6 %}
  <tr><td><img src="{{ line.image_url | image_url: 'email_120' }}" alt="{{ line.product_name | escape }}" width="120"></td>
      <td>{{ line.product_name }}<br><small>{{ line.variant_name }}</small><br>{{ line.quantity }} × {{ line.unit_price | money }}</td></tr>
{% endfor %}
{% if checkout.lines.size > 6 %}<p>+ {{ checkout.lines.size | minus: 6 }} {{ checkout.lines.size | minus: 6 | pluralize: 'more item', 'more items' }}</p>{% endif %}
<p>Total: <strong>{{ checkout.total | money }}</strong></p>
<a class="btn" href="{{ checkout.recovery_url }}">Return to your cart</a>
```

#### R2 — Abandoned checkout, payment step (`abandoned_checkout`)

| Item | Specification |
|---|---|
| Trigger | `checkout.abandoned` where `furthest_step = payment` |
| Entry / concurrency / re-entry | As R1 (shared cooldown: entry filter excludes people with an active R1 enrollment for the same checkout) |
| Exit / goal | As R1; goal window 5 d |

Flow: `d1` delay relative_to last_activity + 30 min → `c1` checkout active → `s0` condition `checkout.payment_failed` (F16 `payment.transaction.failed` on this checkout) → true: `m1f` "Having trouble paying?" (alternative methods list from channel, support contact, recovery CTA) ; false: `m1` "Complete your order" (order summary, delivery promise, secure payment badges) → `d2` 24 h → `m2` reminder with recommendations-free summary + optional SMS → `d3` 24 h → `s1` value split (same as R1 coupon logic, default coupon disabled) → end.
Coupon: off by default (payment-step abandoners have high intent). Optional free-shipping voucher instead of % (`coupon_type: percentage|free_shipping`).
Copy: (1) "Your order is almost complete" / payment-failure variant; (2) "We've saved your details"; (3) optional incentive.
KPIs: as R1 + payment-failure recovery rate.
Settings: `first_delay` (default 30 min), `second_delay` (24 h), `coupon_enabled` (false), `coupon_type`, `coupon_voucher_id`, `coupon_min_cart_value`, `sms_enabled`, `holdout_percent`.

#### R3 — Browse abandonment (`browse_abandonment`)

| Item | Specification |
|---|---|
| Trigger | `product_viewed` (tracking consent `marketing ≠ denied`) |
| Entry filter | `event` condition: `product_viewed` where `product_id = value_ref(event.properties.product_id)` count ≥ `min_views` (2) in last 24 h; no `added_to_cart` in last 24 h; no `order.created` in last 72 h; no active enrollment in R1/R2; customer identified & email reachable; product in stock & published |
| Concurrency | per person, conflict `merge` (collects viewed products into `journey.events`, ≤ 20) |
| Re-entry | after cooldown 7 d |
| Exit | `added_to_cart`, `order.created`, `checkout.created` |
| Goal | `order.created` within 5 d |

Flow: `d1` delay 2 h (lets the session end; merge collects more views) → `c1` condition: still not added to cart → `m1` "Still looking?" email: last viewed product hero (`product` block from `journey.events` most viewed), up to 3 other viewed products, `{% recommendations placement:'email_browse_abandonment' for: products limit:4 %}` (alternatives) → `d2` 48 h → `c2` settings.second_email_enabled ∧ no click on m1 → `m2` bestsellers in `customer.traits.favorite_category_id` → end.
Coupon: none by default (prevents training discount behaviour).
KPIs: enrollments, click rate, conversion rate, attributed revenue, unsubscribe rate (watch ≤ 0.3 %).
Settings: `min_views` (1–5, default 2), `view_window_hours` (24), `delay_hours` (2), `second_email_enabled` (false), `min_product_price` (money, default 0), `exclude_category_ids`, `cooldown_days` (7).

#### R4 — Welcome series (`welcome_series`)

| Item | Specification |
|---|---|
| Trigger | `messaging.consent.changed` with `channel = email`, `topic_key ∈ settings.topics (newsletter)`, `new_status = subscribed`; OR `customer.created` with `source = signup` (toggle `include_account_signups`) |
| Entry filter | `orders_count = 0` for coupon path (others still enter); not previously welcomed |
| Re-entry | never |
| Exit | unsubscribed from email marketing |
| Goal | `order.created` within 14 d, **no** exit on conversion (series continues without discount content: branches check orders) |

Flow: `k1` issue_coupon (first-order template voucher, expires 14 d, only if `settings.coupon_enabled` ∧ orders_count = 0) → `m1` immediate "Welcome to {{ store.name }}" (brand promise, coupon block, bestsellers grid, loyalty program intro if F20 active with `loyalty.program.points_name`) → `d1` 2 d → `m2` brand story / how-to / social proof (reviews) → `d2` 3 d → `c1` coupon unused (`voucher.code_redeemed` not performed for `coupons.k1.voucher_code_id`) ∧ orders_count = 0 → `m3` "Your 10 % code expires in {{ coupons.k1.expires_at | days_until }} days" ; else `m3o` "Thanks for being with us" (category guide, no discount) → end.
KPIs: welcome open/click rate, first-order conversion within 14 d, coupon redemption, unsubscribe rate.
Settings: `topics` (default `newsletter`), `include_account_signups` (true), `coupon_enabled` (true), `coupon_voucher_id`, `coupon_expiry_days` (14), `delays` (2 d, 3 d), `email_count` (2–3).

#### R5 — First purchase nudge (`first_purchase_nudge`)

| Item | Specification |
|---|---|
| Trigger | `segment_entered` of recipe-managed segment "Registered ≥ N days, no orders, engaged": `customer.created within_last…` NOT, `created_at before now-N d`, `orders_count = 0`, `is_guest = false`, engagement ∈ {new, engaged} |
| Entry filter | email reachable; not in active R4 enrollment |
| Re-entry | never |
| Exit / goal | `order.created` (exit) |

Flow: `m1` "Need help choosing?" — favourite-category bestsellers (`trait.favorite_category_id` else store bestsellers), USP list, chat/support CTA → `d1` 5 d → `s1` multi_split: has coupon from R4 unused → `m2a` reminder of existing code; else if `settings.coupon_enabled` → `k1` coupon → `m2b`; else `m2c` social proof → optional `sms_1` (time_window) → end.
KPIs: first-order conversion, time to first order.
Settings: `days_after_signup` (7), `coupon_enabled` (false), `coupon_voucher_id`, `sms_enabled`.

#### R6 — Post-purchase thank-you (`post_purchase_thank_you`)

| Item | Specification |
|---|---|
| Trigger | `order.paid` |
| Entry filter | order not cancelled; customer email reachable for topic `product_updates` OR class transactional-lite (setting) |
| Concurrency | key `event.subject.id` (per order), conflict skip |
| Re-entry | always |
| Exit | `order.cancelled` (same order), `order.refunded` full |

Flow: `d1` 1 d → `s1` multi_split by `order.is_first_order` / `customer.traits.orders_count ≥ settings.vip_order_count` → first: `m1a` founder thank-you + "what happens next" + care guide by category + loyalty points pending (`loyalty.balance_pending`) ; VIP: `m1v` personal VIP thanks + `notify_staff` optional handwritten-note task ; repeat: `m1r` short thanks + social follow (F20 social_follow earn) → end.
KPIs: open/click, social follows, repeat purchase within 60 d (goal `order.created` 60 d, no exit).
Settings: `delay_days` (1), `vip_order_count` (5), `staff_note_task_enabled` (false), `message_class` (marketing default; transactional toggle with justification "order follow-up without promotions").

#### R7 — Cross-sell follow-up (`cross_sell_follow_up`)

| Item | Specification |
|---|---|
| Trigger | `order.fulfillment.delivered` (fallback `order.fulfilled` + `settings.fallback_days` when delivery tracking unavailable — compiled as second trigger journey branch via `delay relative_to`) |
| Entry filter | email reachable; order has ≥ 1 line with F11 complementary relations; no order in last N days after this one |
| Concurrency | per order; Re-entry always (≥ 14 d between entries via cooldown setting) |
| Exit / goal | `order.created` within 10 d (exit) |

Flow: `d1` `settings.days_after_delivery` (7) → `c1` no order since entry → `m1` "Complete your setup" with `{% recommendations placement:'email_cross_sell' for: order limit:4 %}` (F11 complementary/accessory relations of ordered products, excludes owned) → `s1` optional coupon on complementary categories (`value_override`, voucher applicability restricted to recommended categories via template voucher) → end.
KPIs: click rate, cross-sell conversion, revenue per recipient, recommendation CTR (F11).
Settings: `days_after_delivery` (3–60, 7), `fallback_days` (10), `coupon_enabled` (false), `coupon_voucher_id`, `min_order_value`, `exclude_category_ids`, `cooldown_days` (14).

#### R8 — Review request (`review_request`) — supersedes notification `review.request`

| Item | Specification |
|---|---|
| Trigger | `order.fulfillment.delivered` (or `order.fulfilled` + fallback days) |
| Entry filter | email reachable for topic `reviews_feedback` (default opted_in); customer hasn't been asked in last `cooldown_days`; ≥ 1 reviewable line (not digital-only if setting) |
| Concurrency | per person (merge: multiple deliveries collected) |
| Exit | `review.submitted` for all collected lines; order returned (`order.return.requested`) ⇒ exit |
| Goal | `review.submitted` within 14 d (count reviews, no revenue) |

Flow: `d1` `days_after_delivery` (7) → `m1` "How do you like {{ order.lines[0].product_name }}?" with `review_request` block (per line star links → storefront review form pre-filled with rating; token signed per line) + incentive copy `{% if loyalty %}Earn {{ loyalty.earn_preview.review_points }} {{ loyalty.program.points_name }} ({{ loyalty.earn_preview.photo_review_points }} with a photo){% endif %}` → `w1` wait_until `review.submitted` (path `reviewed`) timeout `reminder_after_days` (5) → timeout: `m2` reminder (once) → end. Points are awarded by F20 earn rules on `review.published` (not by this journey) to avoid double grants.
KPIs: review rate (reviews / enrollments), photo review share, average rating, points issued (F20).
Settings: `days_after_delivery` (7), `reminder_enabled` (true), `reminder_after_days` (5), `cooldown_days` (30), `show_loyalty_incentive` (auto when F20 active), `exclude_product_ids`.

#### R9 — Replenishment reminder (`replenishment_reminder`)

| Item | Specification |
|---|---|
| Trigger | `order.fulfillment.delivered` (fallback `order.paid` + `shipping_days` 3) |
| Entry filter | order has ≥ 1 line whose product has attribute `settings.attribute_slug` (`replenishment_days`, F06 numeric) |
| Concurrency | key `event.subject.id` (per order) |
| Re-entry | always |
| Exit | customer purchased any of the replenishable variants after entry (`product_affinity purchased` target variants from order since `enrollment.entered_at`) |
| Goal | `order.created` containing those products within 14 d of the reminder |

Flow: `d1` delay `until_expression` `{{ order | replenishment_due_at: 'replenishment_days', lead_days: settings.lead_days }}` (earliest line due = delivered_at + days × quantity − lead_days; `if_nil: exit`) → `c1` not repurchased → `m1` "Running low on {{ product.name }}?" — products due, one-click **reorder** CTA (`order.reorder_url` → F15 `checkout.create_from_order` with only replenishable lines), subscribe-and-save hint (if merchant enables) → `d2` 7 d → `c2` not repurchased → `m2` reminder (+ optional SMS) → end.
Copy: due products with image & last price, "Reorder in 1 click".
KPIs: reorder rate, days early/late vs due, revenue.
Settings: `attribute_slug` (default `replenishment_days`), `lead_days` (5), `reminder_enabled` (true), `sms_enabled`, `min_days` (7 — ignore shorter cycles).

#### R10 — Win-back (`win_back`)

| Item | Specification |
|---|---|
| Trigger | `segment_entered` recipe segment "Lapsed customers": `orders_count ≥ 1` ∧ `last_order_at not_within_last {inactive_days=90}` ∧ email reachable ∧ engagement ≠ sunset |
| Re-entry | after cooldown 180 d |
| Exit / goal | `order.created` (exit, 30 d goal window) |

Flow (escalating offer): `m1` "We miss you" — new arrivals + `{% recommendations placement:'email_winback' for: customer limit:6 %}` (no discount) → `d1` 7 d → `c1` no click on m1 → … → `k1` issue_coupon tier 1 (`offer_1`, default 10 %, 14 d) → `m2` "Here's 10 % to welcome you back" → `d2` 14 d → `s1` multi_split by `trait.ltv ≥ settings.high_value_ltv` → high: `k2` coupon tier 2 (20 % or free shipping, 14 d) → `m3h` "A special offer for our best customers" ; else `m3` final "Should we stay in touch?" (preference center CTA) → `t1` tag `winback_completed` → end. People still inactive at `second_threshold_days` (180) remain candidates for R20 sunset.
KPIs: reactivation rate, revenue, discount cost (coupon amount redeemed), net revenue after discount, unsubscribe rate.
Settings: `inactive_days` (60–365, 90), `offer_1` (voucher template), `offer_2` (voucher template), `high_value_ltv` (money, default 3 × store AOV), `delays` (7 d, 14 d), `sms_enabled`, `cooldown_days` (180).

#### R11 — Regular check-ups (`regular_check_up`) + staff weekly digest

Part A — customer check-up journey:

| Item | Specification |
|---|---|
| Trigger | `recurring_schedule` every `interval_days` (30/60/90) at `time_of_day` (10:00) recipient timezone; audience `settings.audience_segment_id` (default recipe segment "Active subscribers": email reachable ∧ engagement ∈ {engaged, at_risk}) |
| Entry filter | no marketing email received in last 3 d; not in active win-back/cart journeys |
| Concurrency / re-entry | per person; always (each run) with `per_person_min_interval_days = interval_days` |
| Goal | `order.created` 7 d (no exit) |

Flow: `s1` multi_split by state: (a) `cart_status = abandoned` → `m_cart` "Your saved cart" digest variant; (b) loyalty member with `points_expiring_within_days ≤ 30` → `m_points`; (c) default → `m1` personalised digest built of conditional blocks: "New since your last visit" (`product_grid` collection new arrivals filtered by favourite category), "Back in stock / price drops on your wishlist" (`products` from wishlist with `new_price < added_price`), loyalty balance & next tier progress, "Rate your recent purchase" if review pending, recommendations (`email_digest`). Empty-content guard: `{% abort_message %}` if fewer than 2 sections have content → `d1` 3 d → `c1` no open/click → optional `push_1` → end.
Part B — staff weekly store health digest: enabling the recipe turns on notification `staff.weekly_digest` (§8.16) — Monday 08:00 store tz to selected staff: sales vs previous week (orders, GMV, AOV, conversion — F22), top 5 products, abandoned-checkout recovery rate & recovered revenue (F19), automation revenue by journey, low-stock list (F10 below reorder point), pending returns & reviews to moderate, deliverability alerts (bounce/complaint rates, unverified senders), unsubscribes, failed payments, integration errors.
KPIs: digest open/click, orders within 7 d, unsubscribe rate per run.
Settings: `interval_days` (30|60|90 or custom 7–180), `time_of_day`, `audience_segment_id`, `sections` (multi-select), `min_sections` (2), `staff_digest_enabled` (true), `staff_digest_recipients`, `staff_digest_day` (Mon).

#### R12 — Birthday (`birthday`)

| Item | Specification |
|---|---|
| Trigger | `date_attribute` `customer.birth_date`, `offset_days = −settings.days_before` (7), `time_of_day` 09:00, yearly |
| Entry filter | email (or SMS) reachable; customer active; birthday known ≥ 30 d before (anti-gaming: `birth_date_changed_at` older than 30 d, F14 field) |
| Re-entry | always (yearly via trigger) |
| Exit | none; Goal `order.created` within 14 d |

Flow: `k1` issue_coupon `{voucher_id: settings.voucher_id, starts_at_expression: "{{ customer.birth_date | next_anniversary | minus_days: 7 }}", expires_at_expression: "{{ customer.birth_date | next_anniversary | plus_days: 7 | end_of_day }}"}` (valid ±`validity_days` 7 around the birthday) → `m1` "Happy (early) birthday, {{ customer.first_name }}!" (coupon block with validity, loyalty birthday points shown if F20 birthday rule `loyalty.earn_preview.birthday_points`) → `d1` until birthday 09:00 → `c1` coupon unused → optional `sms_1` "Happy birthday" → `d2` until birthday + validity − 2 d → `c2` unused → `m2` "Your birthday gift expires in 2 days" → end.
Coupon logic: one per customer per year (idempotency on enrollment); Feb 29 ⇒ Feb 28 (BR-F19-62). Loyalty birthday points are granted by F20 earn rule `birthday` (not this journey).
KPIs: redemption rate, revenue, AOV of birthday orders.
Settings: `days_before` (0–30, 7), `validity_days` (±1–30, 7), `voucher_id`, `sms_enabled`, `reminder_enabled`.

#### R13 — Loyalty tier upgrade (`tier_upgrade`)

| Item | Specification |
|---|---|
| Trigger | `loyalty.tier_changed` with `direction = upgrade` (+ second trigger branch `loyalty.tier_grace_started` when `settings.grace_email_enabled`) |
| Entry filter | email reachable (topic `loyalty`); new tier rank ≥ `settings.min_rank` |
| Concurrency | per person, conflict restart |
| Exit | `loyalty.tier_changed` downgrade |

Flow (upgrade): `m1` "Welcome to {{ loyalty.tier.name }}!" — benefits list (from tier benefits: multiplier, free shipping, early access, birthday gift), progress to next tier, optional gift `k1` (free-shipping voucher if `settings.gift_voucher_id`) → `s1` if new tier is top tier ∧ `settings.vip_staff_alert` → `notify_staff` task "Welcome call for new VIP {{ customer.full_name }}" → `d1` 14 d → `m2` "Make the most of {{ loyalty.tier.name }}" (exclusive promotions via tier segment) → end.
Flow (grace): `m_g` "Keep your {{ loyalty.tier.name }} status: spend {{ loyalty.next_tier.remaining | money }} by {{ loyalty.tier.grace_until | date: 'long' }}".
KPIs: post-upgrade 30-d revenue vs pre, retention of tier, grace-save rate.
Settings: `min_rank` (1), `gift_voucher_id`, `vip_staff_alert` (true), `grace_email_enabled` (true).

#### R14 — Back in stock (`back_in_stock`) — supersedes notification `stock.back_in_stock`

| Item | Specification |
|---|---|
| Trigger | `variant.back_in_stock` with resolver `stock_notification_requests` (§8.6.2) |
| Class | transactional by default (customer explicitly requested), topic `back_in_stock`; toggle to marketing |
| Concurrency | key = variant id; re-entry always |
| Exit | order containing the variant; `variant.out_of_stock` (exit before reminder) |
| Goal | `order.created` containing variant within 3 d |

Flow: `m1` email "{{ product.name }} is back!" (product block, size/variant, CTA to PDP with variant preselected; urgency if `available_quantity ≤ 5`) [+ `push_1` if device; + `sms_1` if requested via SMS] → F10 `stock_notification_request.mark_notified` (system step of resolver) → `d1` 24 h → `c1` still in stock ∧ not purchased ∧ `settings.reminder_enabled` → `m2` "Still available — but not for long" (marketing class, requires consent) → end.
Wave logic: resolver sends to requests FIFO in waves sized `available_qty × wave_multiplier (3)` per hour until stock sells out or all notified.
KPIs: notified, conversion within 72 h, revenue, average time to purchase.
Settings: `channels` (email, sms, push), `wave_multiplier` (1–10, 3), `reminder_enabled` (true), `reminder_delay_hours` (24).

#### R15 — Price drop (`price_drop`)

| Item | Specification |
|---|---|
| Trigger | `variant.price_changed` where `(old − new) / old ≥ min_drop_percent` (10 %) ∧ channel listed; resolver `price_drop_interest` |
| Entry filter | email reachable; product in stock; not purchased variant in last 30 d |
| Concurrency | per person, conflict **merge** (collect drops for 1 h) |
| Re-entry | cooldown 3 d |
| Exit | order containing any collected product |

Flow: `d1` 1 h (aggregation window) → `m1` "Price drop on items you love" — loop `journey.events` → products with new price, struck-through old price and **Omnibus prior price** text ("Lowest price in the last 30 days: {{ product.prior_price_30d | money }}") as required in EU channels (`channel.default_country ∈ EU`) → end.
KPIs: conversion, revenue, clicks by source (wishlist vs viewed vs cart).
Settings: `min_drop_percent` (5–90, 10), `sources` (wishlist ✓, viewed ✓, cart ✓), `min_views` (2), `view_window_days` (30), `cooldown_days` (3), `push_enabled`.

#### R16 — Low-stock urgency for carted items (`low_stock_cart`)

| Item | Specification |
|---|---|
| Trigger | `stock.updated` where `available_quantity ≤ settings.threshold` (5) and previous > threshold; resolver `carts_containing_variant` (active within 7 d) |
| Entry filter | email reachable; no message from R1/R2 in last 12 h (`message_activity received source journey R1/R2 within 12h` = false); checkout not completed |
| Concurrency | key = checkout id; re-entry: once per (checkout, variant) via concurrency + cooldown 7 d |
| Exit | checkout completed / order created |

Flow: `m1` "Only {{ event.data.available_quantity }} left of {{ product.name }} in your cart" (cart_lines block with low-stock badge, recovery CTA) → end.
KPIs: conversion within 48 h, revenue.
Settings: `threshold` (1–20, 5), `active_within_days` (7), `min_hours_since_cart_email` (12).

#### R17 — Loyalty points expiring (`points_expiring`)

| Item | Specification |
|---|---|
| Trigger | `loyalty.points_expiring` (F20 emits at configured offsets, default 30 d and 7 d) |
| Entry filter | email reachable (topic `loyalty`); `points ≥ settings.min_points` (50) |
| Concurrency | key `event.data.expires_on` (one per expiry date & offset handled by journey re-entry always) |
| Exit | `loyalty.points_redeemed`; `loyalty.points_expired` |
| Goal | `loyalty.points_redeemed` or `order.created` within 14 d |

Flow: `s1` multi_split: `loyalty.balance_available ≥ min(loyalty.rewards_available.points_cost)` → `m_redeem` "Your {{ event.data.points }} {{ loyalty.program.points_name }} expire on {{ event.data.expires_on | date:'long' }} — redeem for {{ best reward name }}" (rewards affordable grid, CTA to rewards page) ; else → `m_earn` "Use them or lose them — shop now and they count towards …" (pending, earn tips) → (7-day offset event creates a second enrollment) → end.
KPIs: redemption rate before expiry, breakage avoided (points saved), revenue.
Settings: `min_points` (50), `include_reward_grid` (true).

#### R18 — Referral nudge after positive review (`referral_nudge`)

| Item | Specification |
|---|---|
| Trigger | `review.published` with `rating ≥ settings.min_rating` (4) ∧ `verified_purchase`; second trigger branch: `survey_responded` with `score ≥ 9` (from R19) |
| Entry filter | F20 referral program active; email reachable; customer has no `referral.created` as referrer in last 90 d |
| Re-entry | cooldown 90 d |
| Exit | `referral.created` with this customer as referrer |
| Goal | `referral.qualified` within 30 d |

Flow: `d1` 1 d → `m1` "Thanks for the love! Share it and you both get {{ referral reward copy }}" — `loyalty.referral.url`, share buttons (WhatsApp/Viber/Messenger/email/copy link), referee reward ("your friend gets 20 zł off"), referrer reward → `d2` 7 d → `c1` no referral created ∧ clicked m1 → `m2` reminder → end.
KPIs: share click rate, referrals created, qualified referrals, referred revenue (F20).
Settings: `min_rating` (4), `include_nps_promoters` (true), `reminder_enabled`.

#### R19 — NPS / CSAT survey (`nps_survey`)

| Item | Specification |
|---|---|
| Trigger | `order.fulfillment.delivered` (first delivery per order) |
| Entry filter | email reachable (topic `reviews_feedback`); not surveyed in last `cooldown_days` (90); sampling `sample_percent` (100) via random_split |
| Re-entry | after cooldown 90 d |
| Exit | none; Goal `survey_responded` within 7 d |

Flow: `d1` 3 d → `m1` survey email (`survey` block, scale NPS 0–10 or CSAT 1–5; each score is a signed link `links.survey_url(survey_key, score)` that records tracked event `survey_responded {survey_key, score, order_id}` (source `survey`, trusted) and redirects to storefront feedback page `?score=` for an optional comment (`survey.comment` storefront op updates the same event's properties)) → `w1` wait_until `survey_responded` (timeout 5 d → end) → `s1` multi_split on `event.properties.score`: **promoter** (≥ 9 / CSAT 5) → `u1` update_attribute `custom.nps_last = score` → `m_p` thank-you + review/referral CTA (feeds R18) ; **passive** (7–8 / 4) → `m_n` thanks ; **detractor** (≤ 6 / ≤ 3) → `n1` notify_staff task (support queue, link order, comment, due 24 h) → `m_d` "We're sorry — we'll reach out" (+ optional goodwill coupon `k1` if `settings.detractor_coupon`) → end.
KPIs: response rate, NPS (= %promoters − %detractors), CSAT avg, detractor follow-up SLA (tasks closed in 24 h).
Settings: `scale` (nps|csat), `days_after_delivery` (3), `cooldown_days` (90), `sample_percent` (10–100), `detractor_coupon` (false), `detractor_staff_task` (true), `feedback_page_path` (`/feedback`).

#### R20 — Sunset unengaged subscribers (`sunset_unengaged`)

| Item | Specification |
|---|---|
| Trigger | `segment_entered` recipe segment: email subscribed (any marketing topic) ∧ `message_activity received` ≥ 8 marketing emails in 90 d ∧ NOT `opened_human`/`clicked` in `inactive_days` (90) ∧ no order in 180 d ∧ no `page_viewed` in 90 d |
| Re-entry | after cooldown 365 d |
| Exit | any human open/click/order/site visit ⇒ exit and `engagement_status → engaged` |

Flow: `m1` re-permission email "Do you still want to hear from us?" with big button "Yes, keep me subscribed" (tracked link → `email_link_clicked`/goal) and "Unsubscribe" → `w1` wait_until clicked keep link (path `kept`) timeout 14 d → kept: `u1` set `engagement_status` override ⇒ engaged; timeout: `u2` set `engagement_status = sunset` and, if `settings.action = unsubscribe`, consent → `unsubscribed` (source `sunset_policy`) else excluded from marketing by `sunset_policy` (BR-F19-70) → end.
Enabling the recipe sets `automation_settings.sunset_policy.enabled = true`.
KPIs: list size reduction, re-engagement rate, deliverability (open rate, complaint rate trend).
Settings: `inactive_days` (60–365, 90), `min_messages_received` (8), `action` (exclude_marketing|unsubscribe), `wait_days` (14).

#### R21 — Unpaid order reminders & auto-cancel (`unpaid_order_reminder`)

| Item | Specification |
|---|---|
| Trigger | `order.created` where `payment_method_types` ∩ `settings.payment_method_types` (default `bank_transfer`, `cash_on_pickup` excluded) ≠ ∅ ∧ `charge_status = none` |
| Class | **transactional** (justification "payment instructions for placed order") |
| Concurrency | key = order id |
| Exit | `order.paid` (same order), `order.cancelled` |

Flow: (instructions sent by notification `order.bank_transfer_instructions`) → `d1` `first_reminder_days` (2) → `c1` still unpaid → `m1` "Reminder: payment pending for order #{{ order.number }}" (bank details block: account, IBAN, reference, amount, due date) → `d2` `final_reminder_days` (3) → `c2` unpaid → `m2` "Your order will be cancelled on {{ … | date }}" → `d3` `cancel_after_days` (2) → `c3` unpaid ∧ `settings.auto_cancel` → `o1` order_action cancel (reason `unpaid_timeout`, notify_customer: true ⇒ F18 emits `order.cancelled` → notification `order.cancelled`) → `n1` notify_staff (in-app) "Order #… auto-cancelled (unpaid)" → end. If `auto_cancel = false` → `n1` staff task "Follow up unpaid order".
KPIs: payment completion rate after reminder, auto-cancellations, average days to pay.
Settings: `payment_method_types`, `first_reminder_days` (1–14, 2), `final_reminder_days` (1–14, 3), `cancel_after_days` (1–30, 2), `auto_cancel` (true; requires publisher `orders:cancel`), `staff_notify` (true).

#### R22 — Promotion launch (`promotion_launch`) — broadcast pattern

Compiles to a **broadcast** (not a journey) with follow-ups (§8.14.3).

| Item | Specification |
|---|---|
| Audience | `settings.segment_ids` (default: promotion eligibility segments if any, else "Email reachable – promotions") minus exclusions (sunset, recent purchasers within N days optional) |
| Timing | `send_at = promotion.starts_at` (or custom), mode recipient timezone optional |
| A/B | optional subject test 20 % / 4 h / metric click_rate |
| Follow-ups | `resend_non_openers` after 48 h with alternate subject (excluding purchasers); `last_chance` 24 h before `promotion.ends_at` to `clicked_not_purchased` |
| Template | promotion hero, `promotion.*` copy, `product_grid` from promotion's catalogue predicate collection (F13 promotion → collection), countdown text, CTA `promotion.url` |

Optional SMS teaser to SMS-reachable VIP segment 1 h before email. Re-scheduling the F13 promotion (`promotion.updated` with new `starts_at`) re-schedules a still-`scheduled` broadcast and notifies the owner.
KPIs: per wave sent/human opens/clicks, attributed orders & revenue, promotion usage (F13), unsubscribes.
Settings: `promotion_id` (required, status scheduled/active), `segment_ids`, `exclude_recent_purchasers_days` (0 = off), `ab_subject` (bool + variant B subject), `resend_non_openers` (bool, delay 24–96 h), `last_chance` (bool), `sms_teaser` (bool + segment), `send_mode`.

#### R23 — Gift card balance reminder (`gift_card_balance_reminder`)

| Item | Specification |
|---|---|
| Trigger | `gift_card.issued` with recipient email (person = recipient, guest profile created via F14) ; second branch: `gift_card.expiring` (F13, default 30 d before expiry) |
| Class | transactional (account balance information; no promotional blocks — lint warning otherwise) |
| Concurrency | key = gift card id |
| Exit | `gift_card.balance_changed` to 0; gift card expired/deactivated |

Flow (issued): `d1` `first_reminder_days` (30) → `c1` balance > 0 ∧ not expired → `m1` "You still have {{ gift_card.balance | money }} to spend" (last4, redeem link, expiry) → `d2` `second_reminder_days` (60) → `c2` → `m2` → end. Flow (expiring): `c1` balance > 0 → `m_exp` "Your gift card expires on {{ gift_card.expires_on | date:'long' }}" → end.
KPIs: redemption after reminder, outstanding balance reduction.
Settings: `first_reminder_days` (30), `second_reminder_days` (60), `expiry_reminder_enabled` (true).

### 8.16 Transactional notification catalog

Customer notifications are `message_class = transactional` unless marked (M). Default templates are seeded per channel as system templates (`is_system`, `system_key = notification_key`) in all platform default locales. Columns: key · trigger · default enabled · default channels · template outline.

**Account**

| Key | Trigger | On | Channels | Template outline |
|---|---|---|---|---|
| `account.welcome` | `customer.created` (source signup, not guest) | ✔ | email | Greeting, account benefits, loyalty intro (if F20), CTA "Start shopping" |
| `account.email_confirmation` | `customer.confirmation_requested` (F14) | ✔ | email | Confirm button (`token_url`), expiry (24 h) |
| `account.password_reset` | `customer.password_reset_requested` (F14) | ✔ | email | Reset button, expiry (1 h), "not you?" note |
| `account.password_changed` | `customer.password_changed`, `customer.password_reset` (F14) | ✔ | email | Security notice, support link |
| `account.email_change_requested` | `customer.email_change_requested` (F14; to **new** address) | ✔ | email | Confirm new address button |
| `account.email_changed` | `customer.email_changed` (F14; to **old** address) | ✔ | email | Security notice |
| `account.magic_link` | `customer.magic_link_requested` (F14) | ✔ | email | One-click sign-in button, expiry 15 min |
| `account.otp_code` | `customer.otp_requested` (F14) | ✔ | email, sms | Code (6 digits), expiry 10 min |
| `account.data_export_ready` | `customer.gdpr_export_completed` (F14) | ✔ | email | Download link (expires 7 d) |
| `account.deletion_confirmed` | `customer.erased` (F14; rendered before address erasure) | ✔ | email | Confirmation (sent before address erasure) |
| `consent.double_opt_in_confirmation` | §8.11.1 | ✔ | email, sms | Confirm subscription button / reply YES |

**Orders, payments, fulfillment**

| Key | Trigger | On | Channels | Template outline |
|---|---|---|---|---|
| `order.confirmation` | `order.created` (origin checkout/draft with notify) | ✔ | email | Order summary (lines, discounts, shipping, taxes, totals), addresses, delivery method, payment method, `status_url`, legal footer (right of withdrawal link) |
| `order.payment_received` | `order.paid` when payment completed after order creation (async methods) | ✔ | email | "Payment received" + summary |
| `order.payment_failed` | `payment.transaction.failed` on order | ✔ | email | Retry payment link (`order.payment_url`), alternative methods |
| `order.bank_transfer_instructions` | `order.created` with bank transfer | ✔ | email | Bank details block (account, IBAN/BIC, reference, amount, due date), QR (EPC) optional |
| `order.bank_transfer_reminder` | superseded by R21 when active; else `order.created` + 3 d unpaid | ✗ | email | Reminder with bank details |
| `order.payment_link` | F18 draft order "send invoice/payment link" | ✔ | email | Order summary, Pay now button |
| `order.edited` | F18 order edit confirmed | ✔ | email | Changes diff (added/removed lines), new total, balance due/refund info |
| `order.cancelled` | `order.cancelled` | ✔ | email | Cancellation reason, refund info |
| `order.fulfillment_shipped` | `order.fulfillment.shipped` | ✔ | email, sms(✗), push(✗) | Shipped lines, carrier, tracking number & URL, ETA |
| `order.out_for_delivery` | F17 tracking status `out_for_delivery` | ✗ | sms, push, email | "Arriving today" + tracking |
| `order.delivered` | `order.fulfillment.delivered` | ✗ | email | Delivered confirmation, return policy link |
| `order.ready_for_pickup` | F18 pickup fulfillment ready | ✔ | email, sms(✗) | Pickup location, opening hours, pickup code, deadline |
| `order.digital_download` | F18 digital lines fulfilled | ✔ | email | Download links (F07 `digital_download_link`), expiry & limits |
| `order.refund_issued` | `order.refunded` | ✔ | email | Refunded amount, lines, method, timing note |
| `order.return_requested` | `order.return.requested` | ✔ | email | Acknowledgement, next steps |
| `order.return_approved` | `order.return.approved` | ✔ | email | Return label (attachment/link), instructions, deadline |
| `order.return_deadline` | `order.return.deadline_approaching` | ✔ | email | Reminder to send the items back before the ship-by date |
| `order.return_received` | `order.return.received` | ✔ | email | Received, inspection timeline |
| `order.invoice_available` | F18 `order.invoice.sent` (to its `sent_to`) | ✔ | email | Invoice PDF attached or link |
| `gift_card.delivery` | `gift_card.issued` with recipient (scheduled send date respected) | ✔ | email | Card design image, amount, full code, sender name & message, redeem link, expiry |
| `gift_card.purchased` | `gift_card.issued` (to buyer) | ✔ | email | Confirmation of scheduled delivery |
| `stock.back_in_stock` | `variant.back_in_stock` + request resolver | ✔ | email, sms, push | Product, CTA (superseded by R14 when active) |
| `review.request` | `order.fulfillment.delivered` + 7 d (M) | ✗ | email | Star links per line (superseded by R8) |
| `loyalty.reward_redeemed` | `loyalty.points_redeemed` with voucher | ✔ | email | Reward name, code, expiry, how to use |
| `loyalty.points_earned` | `loyalty.points_available` | ✗ | email | Points earned, new balance (opt-in by merchant) |
| `referral.invitation` | F20 `storefront_referral.invite_send` (dispatched in-process; no event carries the address) | ✔ | email | Friend's name, referee reward, link (rate-limited by F20) |
| `referral.reward_earned` | `referral.rewarded` (party referrer) | ✔ | email | Reward details |

**Staff** (audience staff; channels email / in_app (F25) / slack; recipients via `staff_recipients` ∩ F05 preferences)

| Key | Trigger | On | Template outline |
|---|---|---|---|
| `staff.new_order` | `order.created` | ✔ (in_app), email ✗ | Number, customer, total, channel, link |
| `staff.high_value_order` | `order.created` with total ≥ `conditions.min_order_total` | ✔ | Highlighted order, customer LTV, risk flags |
| `staff.low_stock` | `stock.low` | ✔ | Variant, SKU, warehouse, available vs reorder point |
| `staff.payment_failed` | `payment.transaction.failed` on order | ✗ | Order, method, failure reason |
| `staff.new_return` | `order.return.requested` | ✔ | RMA, reasons, link |
| `staff.dispute_opened` | `payment.dispute.opened` | ✔ | Amount, reason, evidence due date |
| `staff.integration_error` | F24 connection status error / F19 sender degraded / provider error rate > 5 % | ✔ | Integration, error, remediation link |
| `staff.review_submitted` | `review.submitted` (moderation queue) | ✗ | Product, rating, excerpt |
| `staff.automation_alert` | journey failure rate > 5 % over 1 h, broadcast failed, segment evaluation error, draft messages awaiting approval | ✔ | Object, metric, link |
| `staff.weekly_digest` | schedule (R11 Part B; default Monday 08:00) | ✗ | KPI digest (§8.15 R11) |

### 8.17 Attribution

```
on order event (settings.attribution_event) for order O (customer C, created_at T):
  if exists conversion_attribution(O, last_touch): return                              # idempotent
  candidates = messages to C (or visitors linked to C) with message_class marketing
               (+ transactional if setting), sent_at < T, not is_test
  click = latest message_event clicked (not bot) with occurred_at ∈ [T − click_window, T]
  if click: write attribution(model=last_touch, touch_type=click, message=click.message, touch_at=click.at)
  elif open_window > 0:
       open = latest opened (human) ∈ [T − open_window, T]
       if open: write attribution(... touch_type=open ...)
  if written: message.converted_at = T; message_event converted; message_daily_stat.converted/revenue += …;
              journey_node_stat.revenue (node of message) += …
  for e in enrollments of C with goal event = order event, entered_at ≤ T ≤ goal_deadline_at, converted_at null:
       goal filters match ⇒ e.converted_at = T; conversion_attribution(model=journey_goal, touch_type=goal, is_holdout=e.is_holdout)
       journey.converted outbox; node stats converted_after for nodes visited by e
on order.cancelled: attribution.status = reversed (both models); stats decremented on the day of reversal
on order.refunded: refunded_amount += amount
```
Revenue amounts: order `total` (gross, incl. shipping & tax) by default; `automation_settings` could switch to `subtotal_after_discounts` (open question §17). Reporting currency conversion uses the F05 rate of the order date.

### 8.18 Campaign launch check

```
launch_check(campaign):
  for item in items (summary via owner read):
    promotion | voucher | discount_code_batch → status ∈ {scheduled, active}; window & channel overlap
    broadcast → scheduled inside window; sender verified per channel locale; audience size > 0
    journey   → published & active; trigger not paused
    segment   → size > 0 (warn < 50)
    storefront_layout | page → published, or scheduled publish ≤ starts_at
    loyalty_earn_rule → active range overlaps window
    recommendation_placement → enabled
  campaign → dates set; utm unique; goal & budget (info)
  return issues (blocker | warning | info) with deep links
```
Advisory only: it never blocks an item. Shown on the campaign and in the F25 home widget 48 h before `starts_at`.

### 8.19 Campaign results

```
results(c, range = window + tail, model = c.attribution_model ?? F22 default):
  orders = F22.attributed_orders(c.utm_campaign, model, range, channels)
         ∪ F13.orders_with_allocations(linked discount ids, range)       # code-only, credit 1.0
  dedupe by order_id
  revenue_net   = Σ credit × order net_sales (reporting currency)
  discount_cost = BR-F19-154
  sessions, new_customers, conversion_rate = F22 by utm_campaign
  per item: F13 redemptions & cost; journeys/broadcasts: sends, deliveries, clicks, unsubscribes,
            last-touch revenue (separate line); F11 placement clicks; F21/F27 page views
  goal_progress = metric / goal.target
```
Read-through, cached 15 min per (campaign, range, model). Until F22 multi-touch (F22.28) exists, `model` is limited to F22's session-based last non-direct.

### 8.20 Phrase catalog (03 R-31)

> Strict words in code. Everyday words on screen. One definition connects them.

#### 8.20.1 Definition

A **phrase** is a complete sentence with a few editable slots. The merchant never picks a field, an operator and a value separately. Phrases are declared in `packages/contracts`:

```ts
definePhrase({
  key: 'orders.none_within',
  category: 'orders',                          // section in the picker
  usable_in: ['audience', 'check'],
  message: 'campaigns.phrase.orders_none_within',
  slots: { days: { type: 'integer', min: 1, max: 730, default: 90 } },
  compile: ({ days }) => all(                  // strict grammar of §8.4, the only thing stored
    orderAggregate('orders_count', 'gte', 1),
    orderAggregate('days_since_last_order', 'gte', days),
  ),
  match: (condition) => …,                     // strict grammar → slots, or null
});
```

- `compile` output is stored; the screen finds the phrase again with `match` (BR-F19-158).
- A rule created through the API or MCP that matches no phrase is shown as "Custom rule, made outside this screen". It can be kept or removed, not edited, and saving other changes leaves it intact.
- The same catalog feeds the picker, the summary under each step, the review page and `journey_explain`.
- Triggers, steps, settings, drop reasons and `JRN_*` codes have messages in the same namespace (BR-F19-157).

#### 8.20.2 Writing rules

1. **Say the time span in the sentence.** Customer.io's "has been performed" means *ever*, while an exit only looks at what happens after entry. Ours says "ever", "in the last 30 days" or "since this automation started".
2. **Say who is included.** Customer.io's "not in the past X days" silently skips new customers. We have two separate phrases: "never ordered" and "ordered before, but not in…".
3. **Left is not the same as isn't in.** "Leaves the audience" and "isn't in the audience" are different phrases.
4. **Numbers and dates get real inputs:** a number with days, a date picker, an amount with currency. No formats to learn.
5. **Whole sentences only** (BR-F26-03). Slots are F26 rich tags, so every language can order them freely.
6. **Avoid gendered verbs.** Bosnian, Croatian and Serbian past tense carries gender ("naručio/naručila"). Prefer noun forms: "Bez narudžbe u…".
7. **Errors say what to do**, not what failed.

#### 8.20.3 MVP phrases

Bosnian texts are drafts for a native-speaker review; `hr` and `sr` follow from it.

| English | Bosnian (draft) | Strict definition |
|---|---|---|
| Has ordered at least **[2]** times | Najmanje **[2]** narudžbe | `orders_count gte 2` |
| Has never ordered | Bez ijedne narudžbe | `orders_count eq 0` |
| Ordered in the last **[30]** days | Narudžba u posljednjih **[30]** dana | `last_order_at within_last 30d` |
| Has ordered before, but not in the last **[90]** days | Ranije narudžbe, ali nijedna u posljednjih **[90]** dana | `orders_count gte 1` and `days_since_last_order gte 90` |
| Has spent at least **[500 KM]** in total | Ukupna potrošnja najmanje **[500 KM]** | `total_spent gte 500.00 BAM` |
| Has bought **[product or category]** | Kupljeno: **[proizvod ili kategorija]** | `product_affinity purchased` |
| Has never bought **[product or category]** | Nikad kupljeno: **[proizvod ili kategorija]** | the same, `count eq 0` |
| Became a customer in the last **[30]** days | Kupac tek u posljednjih **[30]** dana | `customer.created_at within_last 30d` |
| Lives in **[place]** | Mjesto: **[mjesto]** | `geography in` |
| Uses the store in **[language]** | Jezik: **[jezik]** | `customer.locale in` |
| Has the tag **[tag]** | Oznaka: **[oznaka]** | `custom.tags contains_any` |
| Is in the customer group **[group]** | Grupa kupaca: **[grupa]** | `customer_group in` |
| Clicked an email in the last **[90]** days | Klik na e-poštu u posljednjih **[90]** dana | `message_activity clicked` |
| Cart is worth at least **[100 KM]** *(check only)* | Vrijednost korpe najmanje **[100 KM]** | `context checkout.currency eq` and `checkout.total gte` |
| This is their first order *(check only)* | Ovo je prva narudžba | `orders_count eq 1` (order events do not carry `is_first_order` yet) |

"Can receive marketing email" is not a phrase. It is always applied and shown beside the count: "1,240 customers, 860 can receive email".

#### 8.20.4 Drop reasons

| Code | On screen |
|---|---|
| `no_consent` | This customer hasn't agreed to marketing emails. |
| `no_address` | We don't have an email address for this customer. |
| `suppressed` | This address is blocked because earlier emails bounced or were marked as spam. |
| `frequency_cap` | This customer already got [4] marketing emails in [7] days. *Change the limit* |
| `render_error` | Something in this email couldn't be filled in. *Open the email* |
| `channel_not_configured` | Email sending isn't set up yet. *Set it up* |
| `sender_unverified` | Your sending address isn't confirmed yet. *Confirm it* |
| `broadcast_cancelled` | The email was cancelled before it was sent. |
| `expired` (results only, not a drop reason) | It waited longer than a day, so it was left out. |

Every other `drop_reason` also has a text before the feature that can produce it is offered.

#### 8.20.5 Publishing problems

| Code | On screen |
|---|---|
| `JRN_PORT_REQUIRED` | Choose what happens when the answer is No. |
| `JRN_MISSING_TEMPLATE` | This step has no email yet. |
| `JRN_TEMPLATE_CONTEXT_MISSING` | This email shows cart items, but the automation doesn't start from a cart. |
| `JRN_COUPON_TEMPLATE_INVALID` | This discount is no longer active. Choose another. |
| `JRN_COUPON_MISSING` | This email shows a discount code, but not every customer gets one before it. Add 'Give a discount code' earlier, or remove the code from the email. |
| `JRN_COUPON_EXPIRES_EARLY` | The code expires before this email is sent. Make the code valid for longer, or wait less. |

#### 8.20.6 Checks

- **Banned words (F26 §8.8 rule 8).** English source messages in `campaigns.*`, except `campaigns.dev.*`, may not contain: event, attribute, node, port, segment, enrollment, payload, webhook, Liquid, JSON, boolean, null, timestamp, trigger, concurrency, suppression, UTM.
- **Contract tests.** For every phrase, `match(compile(slots))` returns the same slots, and no definition matches two phrases.
- **Coverage test.** Every offered drop reason, `JRN_*` code and step type has a text in `en`, `bs`, `hr`, `sr` and every other GA dashboard locale.
- **People test.** Before release, three shop owners each set up an abandoned cart automation and a win-back audience without help.

---

## 9. API

Operations follow 01 §11 (cursor lists ≤ 100, `expected_version`, `Idempotency-Key`, error shape). MCP tool name = operation name with `_`.

### 9.1 Domain error codes

| Code | Meaning |
|---|---|
| `TRACK_INVALID_EVENT_NAME`, `TRACK_RESERVED_NAME`, `TRACK_PROPERTIES_INVALID`, `TRACK_PAYLOAD_TOO_LARGE`, `TRACK_BATCH_TOO_LARGE`, `TRACK_TIMESTAMP_OUT_OF_RANGE`, `TRACK_EVENT_BLOCKED`, `TRACK_EVENT_LIMIT`, `TRACK_SCHEMA_MISMATCH`, `TRACK_SOURCE_NOT_ALLOWED`, `TRACK_DISABLED`, `TRACK_CONSENT_MISSING` (warning status) | Ingestion |
| `IDENTIFY_CONFLICT` | Visitor already linked to another customer (unverified) |
| `ATTRIBUTE_TYPE_MISMATCH`, `ATTRIBUTE_NOT_WRITABLE`, `ATTRIBUTE_LIMIT` | Profile attributes |
| `SEGMENT_INVALID_DEFINITION`, `SEGMENT_CYCLE`, `SEGMENT_TOO_COMPLEX`, `SEGMENT_LOOKBACK_EXCEEDS_RETENTION`, `SEGMENT_NOT_STATIC`, `SEGMENT_SYSTEM_READ_ONLY` | Segments |
| `JOURNEY_VALIDATION_FAILED` (`details.errors[]` with JRN_* codes) , `JOURNEY_NOT_EDITABLE`, `JOURNEY_NO_DRAFT`, `JOURNEY_TRIGGER_MISMATCH` (API trigger on non-API journey), `JOURNEY_RECIPE_LOCKED`, `ENROLLMENT_NOT_ACTIVE`, `ENROLLMENT_DUPLICATE` | Journeys |
| `RECIPE_UNKNOWN`, `RECIPE_SETTINGS_INVALID`, `RECIPE_SINGLE_INSTANCE`, `RECIPE_REQUIREMENT_MISSING` | Recipes |
| `TEMPLATE_LIQUID_SYNTAX`, `TEMPLATE_RENDER_ERROR`, `TEMPLATE_MISSING_UNSUBSCRIBE`, `TEMPLATE_IN_USE`, `TEMPLATE_SYSTEM_PROTECTED`, `TEMPLATE_TOO_LARGE` | Templates |
| `CHANNEL_NOT_CONFIGURED`, `SENDER_NOT_VERIFIED`, `DOMAIN_VERIFICATION_FAILED`, `PROVIDER_ERROR` | Providers |
| `RECIPIENT_NOT_REACHABLE`, `MESSAGE_SUPPRESSED`, `CONSENT_REQUIRED`, `CONSENT_ADDRESS_MISSING`, `TEST_RECIPIENT_NOT_ALLOWED` | Sending |
| `BROADCAST_STATE`, `BROADCAST_AUDIENCE_EMPTY`, `BROADCAST_AB_AUDIENCE_TOO_SMALL`, `BROADCAST_SCHEDULE_TOO_SOON` | Broadcasts |
| `PREFERENCE_TOKEN_INVALID`, `UNSUBSCRIBE_TOKEN_INVALID`, `CONSENT_TOKEN_INVALID` (double opt-in link invalid or expired), `WEBHOOK_TRIGGER_UNAUTHORIZED` | Public endpoints |
| `CAMPAIGN_ITEM_TAKEN`, `UTM_LOCKED`; warnings `ITEM_OUTSIDE_WINDOW`, `ITEM_CHANNEL_MISMATCH` | Campaigns |
| Standard: `NOT_FOUND`, `INVALID`, `REQUIRED`, `UNIQUE`, `CONFLICT`, `PERMISSION_DENIED`, `RATE_LIMITED`, `PLAN_LIMIT_EXCEEDED`, `DEPENDENCY`, `STATE_TRANSITION` | |

### 9.2 People, profiles & events (Admin)

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `person.get` | `customer_id` | Customer summary + `profile {attributes, traits, timezone, engagement}`, reachability per channel, active enrollments, segments, consent summary | `customers:read` | | NOT_FOUND |
| `person.list` | filter `{segment_id?, rfm_segment?, engagement_status?, has_email_consent?, attribute filters (≤ 5), search}`, sort `last_seen_at|ltv|last_order_at|created_at` | Cursor list | `customers:read` | | |
| `person.timeline` | `customer_id | visitor_id`, `types[] (events|messages|journeys|segments|consent|orders)`, `from`, `to`, cursor | Merged, time-ordered items `{at, kind, title, detail, links}` | `customers:read` (+ `messages:read_content` for bodies) | | |
| `person.update_attributes` | `customer_id`, `set {key: value}`, `unset [keys]` | Profile | `customers:write` | `profile.updated` | ATTRIBUTE_TYPE_MISMATCH, ATTRIBUTE_NOT_WRITABLE |
| `person.set_test_profile` | `customer_id`, `is_test_profile` | Profile | `automations:write` | | |
| `person.identity_signals` (internal F20) | `customer_id | visitor_id` | §8.1.4 | internal | | |
| `visitor.get` / `visitor.list` | id / filters (`customer_id`, `is_suspected_bot`) | Visitor(s) | `customers:read` | | |
| `event.track_server` | `{customer_id | email | external_reference | anonymous_id, name, properties, occurred_at?, message_id?, channel_id?, context?}` × ≤ 100 | `{results[{status: accepted|duplicate|rejected, id?, error?}]}` | `automations:track_events` (secret key) | `tracking.event.recorded` | TRACK_* |
| `event.identify_server` | `{customer_id | email | external_reference, anonymous_id?, traits, create_if_missing}` | `{customer_id, visitor_id?}` | `automations:track_events` | `tracking.visitor.identified`, `profile.updated` | IDENTIFY_CONFLICT, ATTRIBUTE_* |
| `event.import` | F23 file (CSV/NDJSON) mapping to track/identify, `occurred_at` backfill ≤ retention, `trigger_journeys = false` (fixed) | F23 `import_job` | `automations:track_events` + `imports:run` | (no journey triggers) | row errors |
| `event.list` | `customer_id?`, `visitor_id?`, `name?`, `from/to`, cursor | Events | `customers:read` | | |
| `attribute_definition.create/update/archive/list` | §5.5 fields | Definition | `automations:write` (list: `automations:read`) | | UNIQUE, BR-F19-05/06 violations `INVALID` |
| `event_definition.create/update/list/block/unblock` | §5.6 fields | Definition | `automations:write` | | |
| `profile_traits.recompute` | `customer_id?` (all if omitted, async) | Job | `automations:write` | | |
| `tracking.health` | `channel_id?`, `days? (1–30, default 7)` | `{status, checks: [{key, status, value, threshold, hint_key, docs_url}], by_channel[], computed_at}` (§8.2.8) | `automations:read` | | |
| `tracking.stats` | `from`, `to`, `channel_id?`, `source?`, `event_name?`, group by `day\|event_name\|source` | Rows of `tracking_daily_stat` | `automations:read` | | |

### 9.3 Segments

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `segment.create` | `name, kind (dynamic|static), definition?, refresh_mode?, emit_initial_events?, folder?, tags?` | Segment (status building) | `segments:write` | | SEGMENT_* |
| `segment.update` | `id, expected_version, name?, definition?, silent_rebuild?` | Segment | `segments:write` | | SEGMENT_*, SEGMENT_SYSTEM_READ_ONLY |
| `segment.preview` | `definition`, `sample_size ≤ 50` | `{count, estimated: bool, reachable {email, sms, push}, sample[ {customer_id, name, email_masked, matched_reasons} ], warnings[], compile_ms}` | `segments:read` | | SEGMENT_* |
| `segment.get` / `segment.list` | id / filter `kind, status, folder, tag, search, used_by` | Segment(s) with counts | `segments:read` | | |
| `segment.members` | `id`, cursor, `include_exited?` | Members `{customer_id, entered_at, source}` | `segments:read` + `customers:read` | | |
| `segment.members_add` / `segment.members_remove` | `id`, `customer_ids[] ≤ 100` or `emails[]` | Counts `{added, skipped, not_found[]}` | `segments:write` | `segment.entered/exited` | SEGMENT_NOT_STATIC |
| `segment.import_csv` | `id`, file (F09 upload), `match_by (email|customer_id|external_reference)`, `mode (add|replace)` | F23 `import_job` | `segments:write` + `imports:run` | | |
| `segment.export` | `id`, fields | F23 `export_job` | `segments:read` + `customers:export` | | |
| `segment.recompute` | `id` | Job | `segments:write` | | |
| `segment.archive` / `segment.delete` | `id` | Segment / ok | `segments:delete` | | DEPENDENCY |
| `segment.is_member` (internal F13) | `customer_id, segment_ids[]` | `{segment_id: bool}` | internal | | |
| `segment.create_system` / `segment.archive_system` (internal F20) | `{key, name, definition}` / `{key}` | `{segment_id}` | internal | | |
| `segment.size_history` | `id`, `from/to` | Daily member counts | `segments:read` | | |

### 9.4 Journeys

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `journey.create` | `name, description?, trigger_type, message_class?, settings…` | Journey (draft) + draft version with `start` node | `automations:write` | | |
| `journey.update` | `id, expected_version`, journey-level settings (name, priority, rate limit, holdout, schedule, defaults, `layout`) | Journey | `automations:write` | | |
| `journey.draft_get` / `journey.draft_save` | `id` / `id, expected_version, trigger_config, entry_filter, re_entry…, exit_conditions, goal, graph` | Version + `validation` | `automations:write` | | CONFLICT, INVALID (schema) |
| `journey.draft_create_from_version` | `id, version_number` | Draft (copy) | `automations:write` | | JOURNEY_NOT_EDITABLE (draft exists) |
| `journey.validate` | `id` | `{errors[], warnings[]}` | `automations:read` | | |
| `journey.publish` | `id, migration_policy (keep|migrate|exit_all), migration_unmapped?, change_note?` | Journey (active) + version | `automations:publish` | `journey.version.published`, `journey.status_changed` | JOURNEY_VALIDATION_FAILED, JOURNEY_RECIPE_LOCKED, PLAN_LIMIT_EXCEEDED |
| `journey.pause` / `journey.resume` | `id` | Journey | `automations:publish` | `journey.status_changed` | STATE_TRANSITION |
| `journey.stop` | `id, mode (let_finish|exit_all)` | Journey | `automations:publish` | `journey.status_changed` | |
| `journey.archive` / `journey.delete` | `id` (delete only drafts never published) | ok | `automations:delete` | | STATE_TRANSITION |
| `journey.duplicate` | `id, name` | New draft journey | `automations:write` | | |
| `journey.get` / `journey.list` | id / filters `status, trigger_type, recipe_key, tag, folder, search` | Journey(s) + stats | `automations:read` | | |
| `journey.versions` | `id` | Versions list with diff summary | `automations:read` | | |
| `journey.version_diff` | `id, from, to` | Node/edge/config diff | `automations:read` | | |
| `journey.trigger` | `journey_id, person {customer_id|email|external_reference}, payload ≤ 64 KB` (+ Idempotency-Key) | `{enrollment_id | rejected_reason}` | `automations:manage_enrollments` (or secret key with it) | `journey.enrolled` | JOURNEY_TRIGGER_MISMATCH, ENROLLMENT_DUPLICATE |
| `journey.enroll` (manual add) | `journey_id, customer_ids[] ≤ 100 | segment_id (snapshot, async)`, `skip_entry_filter = false` | Counts / job | `automations:manage_enrollments` | `journey.enrolled` | |
| `enrollment.list` | `journey_id`, filters `status, node_id, is_holdout, converted` | Enrollments | `automations:read` | | |
| `enrollment.get` | `id` | Enrollment + step log + context (PII masked w/o `customers:read`) | `automations:read` | | |
| `enrollment.exit` | `id | ids[] ≤ 100`, `reason_note` | Enrollments | `automations:manage_enrollments` | `journey.exited` | ENROLLMENT_NOT_ACTIVE |
| `enrollment.retry_step` | `id` (failed step) | Enrollment | `automations:manage_enrollments` | | STATE_TRANSITION |
| `enrollment.move` | `id, node_id` (same version) | Enrollment | `automations:manage_enrollments` | | INVALID |
| `journey.test_send` | `journey_id, node_id, customer_id | fixture, trigger_payload?, recipients[] ≤ 10` | Messages | `automations:write` | | TEST_RECIPIENT_NOT_ALLOWED |
| `journey.simulate` | §8.10 input | Timeline | `automations:read` | | |
| `journey.test_enroll` | `journey_id, customer_id (test profile), time_scale, use_draft: bool` | Enrollment | `automations:write` | | INVALID (not test profile in prod) |
| `journey.stats` | `id, version?, from, to, granularity` | Totals, time series, per-node stats, A/B results, holdout lift, revenue | `automations:read` | | |
| `journey.webhook_token_rotate` | `id` | New URL (shown once) | `automations:publish` | | |
| `message.approve_drafts` / `message.reject_drafts` | `message_ids[] ≤ 100 | node filter` | Counts | `messages:send_broadcast` | | |

### 9.5 Recipes

| Operation | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `recipe.list` | — | Catalog `{key, name, category, description, requires_met: bool, missing[], active_journey_id?, settings_schema, default_settings, preview_graph}` | `automations:read` | |
| `journey.create_from_recipe` | `recipe_key, settings, name?` | Draft journey (or draft broadcast for R22) + seeded templates | `automations:write` (+ `templates:write`) | RECIPE_UNKNOWN, RECIPE_SETTINGS_INVALID, RECIPE_SINGLE_INSTANCE, RECIPE_REQUIREMENT_MISSING |
| `journey.recipe_settings_update` | `journey_id, settings` | Recompiled draft | `automations:write` | JOURNEY_RECIPE_LOCKED (detached) |
| `journey.recipe_detach` | `journey_id` | Journey | `automations:write` | |
| `recipe.activate` (composite) | `recipe_key, settings` ⇒ create + publish | Active journey | `automations:publish` | as above + JOURNEY_VALIDATION_FAILED |

### 9.6 Broadcasts

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `broadcast.create` / `broadcast.update` | §5.16 fields | Broadcast (draft) | `messages:send_broadcast` | | |
| `broadcast.preview_audience` | `audience` | `{count, reachable, excluded_by {consent, suppression, sunset, caps_estimate}}` | `messages:send_broadcast` | | |
| `broadcast.schedule` | `id, send_at?, send_mode` | Broadcast (scheduled) | `messages:send_broadcast` | | BROADCAST_SCHEDULE_TOO_SOON, BROADCAST_AUDIENCE_EMPTY, SENDER_NOT_VERIFIED, BROADCAST_AB_AUDIENCE_TOO_SMALL |
| `broadcast.send_now` | `id` | Broadcast (sending) | `messages:send_broadcast` | `broadcast.started` | |
| `broadcast.unschedule` / `pause` / `resume` / `cancel` | `id` | Broadcast | `messages:send_broadcast` | `broadcast.status_changed` | BROADCAST_STATE |
| `broadcast.test_send` | `id, recipients[] ≤ 10, customer_id?` | Messages | `messages:send_broadcast` | | |
| `broadcast.select_winner` | `id, variant_key` (manual override) | Broadcast | `messages:send_broadcast` | | BROADCAST_STATE |
| `broadcast.get/list/stats/duplicate` | | | `messages:read` | | |

Part 1 (§16.1) builds `create`, `update`, `delete` (drafts only), `preview_audience` (answers `{count, will_receive, skipped, skipped_by_reason[]}`), `schedule`, `send_now`, `unschedule`, `pause`, `resume`, `cancel`, `get`, `list` and `stats`.

### 9.7 Templates

| Operation | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `template.create` | `key, name, kind, channel, category, editor, layout_template_id?` | Template + draft v1 | `templates:write` | UNIQUE |
| `template.update` | `id, expected_version?, name?, category?, layout_template_id?, description?, folder?, tags?` | Template | `templates:write` | CONFLICT |
| `template.draft_save` | `id, expected_version, default_locale, contents` | Draft + lint | `templates:write` | TEMPLATE_LIQUID_SYNTAX (as lint, saves anyway), TEMPLATE_TOO_LARGE |
| `template.publish` | `id, change_note?` | Version | `templates:write` | TEMPLATE_MISSING_UNSUBSCRIBE, TEMPLATE_LIQUID_SYNTAX |
| `template.preview` | `id, version?, locale, customer_id | fixture_key (sample_order|sample_checkout|…), trigger_payload?, device (desktop|mobile|dark)` | `{subject, preheader, html, text, sms_segments, size_bytes, warnings}` | `templates:read` (+ `customers:read` for real profile) | TEMPLATE_RENDER_ERROR |
| `template.test_send` | `id, version?, locale, recipients[] ≤ 10, customer_id?` | Messages | `templates:write` | TEST_RECIPIENT_NOT_ALLOWED |
| `template.duplicate` / `archive` / `delete` | | | `templates:write` / `templates:delete` | TEMPLATE_IN_USE, TEMPLATE_SYSTEM_PROTECTED |
| `template.reset_to_default` | `id` (system) | New published version from the seed (the previous one is archived) | `templates:write` | |
| `template.versions` / `template.get` / `template.list` | | | `templates:read` | |
| `template.render_html_import` | `html` (code import) | Content (code editor) | `templates:write` | |

### 9.8 Messaging configuration

| Operation | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `messaging_channel_config.create/update/disable/delete/list/test` | §5.19 fields; `test` sends a provider health check / test message | Config | `messages:configure` | PROVIDER_ERROR, DEPENDENCY |
| `sender_identity.create/update/delete/list` | §5.20 fields | Identity with `dns_records` | `messages:configure` | UNIQUE |
| `sender_identity.verify` | `id` | Identity (status) | `messages:configure` | DOMAIN_VERIFICATION_FAILED |
| `tracking_domain.verify` | `channel_config_id` | Status | `messages:configure` | |
| `subscription_topic.create/update/archive/list/reorder` | §5.23 + translations | Topic | `messages:configure` | |
| `frequency_cap_policy.create/update/delete/list` | §5.27 | Policy | `messages:configure` | |
| `automation_settings.get/update` | §5.1 fields | Settings | `messages:configure` (tracking/retention fields also need `automations:write`) | INVALID |
| `notification_setting.list` | `sales_channel_id?` (effective settings with that channel's overrides) | `{items: Setting[], email_provider_missing}` | `messages:read` | |
| `notification_setting.update` | `notification_key, channel, sales_channel_id?, is_enabled, template_id, sender_identity_id, delay_seconds, conditions, staff_recipients, bcc_emails, attach_invoice_pdf, confirm_disable?, reset?, expected_version?` | Setting | `messages:configure` | INVALID `confirm_disable` (BR-F19-103) |
| `notification.send_manual` | `notification_key, subject_id (order/customer), channel? (email|sms), recipient_override?` (e.g. resend order confirmation) | Message | `messages:configure` (`orders:write` for order keys: not yet, see §16.1) | RECIPIENT_NOT_REACHABLE |
| `suppression.list/add/remove` | `channel, address | address_hash, reason, note` | Entry | `messages:manage_suppressions` | REQUIRED (removal_reason) |
| `consent.list` (per customer) / `consent.history` | `customer_id` | Consent rows / events | `customers:read` | |
| `consent.update` (admin) | `customer_id, channel, topic_id?, status, source = admin, source_detail (required), consent_text?` | Consent | `messages:manage_consent` | CONSENT_ADDRESS_MISSING |
| `consent.import` | F23 file: email/phone, channel, topic, status, consented_at, source_detail, proof | Job | `messages:manage_consent` + `imports:run` | row errors |

### 9.9 Messages & analytics

| Operation | Input | Output | Permission |
|---|---|---|---|
| `message.list` | filters `customer_id, channel, status, drop_reason, source_type, journey_id, broadcast_id, notification_key, from/to`, cursor | Messages (addresses masked w/o `customers:read`) | `messages:read` |
| `message.get` | `id` | Message + events (+ rendered body if retained, `messages:read_content`) | `messages:read` |
| `message.resend` | `id` (failed/bounced transactional only) | New message | `messages:configure` |
| `message.send_transactional` (API) | `template_key, to {customer_id|email|phone}, data (trigger.*), locale?, attachments?` (+ Idempotency-Key) | Message | `messages:send_transactional`¹ |
| `analytics.messaging_overview` | `from, to, channel?, source_type?` | KPIs (sent, delivered, human open rate, CTR, bounce, complaint, unsub, attributed revenue, cost), time series | `messages:read` |
| `analytics.deliverability` | `from, to, sender_identity_id?, domain_group (gmail|outlook|yahoo|other)` | Bounce/complaint/deferral rates by mailbox provider, top bounce codes, suppression growth, DNS status | `messages:read` |
| `analytics.attribution` | `from, to, group_by (journey|broadcast|node|template|channel)` | Attributed & goal revenue, orders, holdout lift | `messages:read` + `automations:read` |

¹ `messages:send_transactional` is an action on resource `messages` introduced here for developer-sent transactional API messages.

### 9.10 Storefront operations (publishable key ± customer token)

| Operation | Input | Output | Notes / errors |
|---|---|---|---|
| `events.track` | `anonymous_id, name, properties, context {consent, page, campaign, locale, timezone, …}, message_id?, timestamp?` (batch ≤ 100 via `events.batch`) | `{results[]}` (202) | BR-F19-08..13; TRACK_* |
| `events.page` | `anonymous_id, url, path, title, referrer, properties` | ok | Sugar for `page_viewed` |
| *(any Storefront API op)* | Headers `X-Visitor-Id`, `X-Session-Id`, `X-Consent`, `X-Sdk` | — | Identity & consent context for auto-capture (§8.2.7); also read by F22 search attribution and personalization |
| `events.identify` | `anonymous_id, email? (unverified) | customer token, traits?, message_token?` | `{linked: bool}` | IDENTIFY_CONFLICT (ignored), traits only writable per BR-F19-03 |
| `consent.subscribe` | `email | phone | customer token, channel, topic_keys[]?, consent_text, form_id?, anonymous_id?` | `{status: subscribed|pending_confirmation}` | Creates guest profile; DOI flow; rate limit 5/min per IP hash, CAPTCHA token pass-through optional |
| `consent.confirm` | `token` | `{status}` | DOI confirmation (also hosted endpoint) |
| `preferences.get` | `pref_token | customer token` | `{channels: {email: {address_masked, global_status, topics: [{key, name, description, status}]}, sms: {...}}}` | PREFERENCE_TOKEN_INVALID |
| `preferences.update` | `pref_token | customer token, changes [{channel, topic_key?, status}]` | Same as get | Opt-in may need DOI |
| `consent.unsubscribe` | `token, scope? (topic|all)` | `{unsubscribed: [...]}` | UNSUBSCRIBE_TOKEN_INVALID |
| `push_device.register` / `push_device.unregister` | `anonymous_id | customer token, platform, provider, token, app_id, locale, timezone, permission_status` | `{push_device_id}` | |
| `inbox.list` | `anonymous_id | customer token, page_path?, slot?` | In-app messages `[{message_id, layout, title, body_html, image_url, buttons, display}]` | Only `status ∈ {sent, delivered}` not expired |
| `inbox.ack` | `message_id, action (displayed|clicked|dismissed), button_index?` | ok | Records message_event |
| `survey.respond` / `survey.comment` | signed `survey_token, score` / `comment ≤ 2 000` | `{redirect_url}` | Hosted link variant at `/s/{token}` |
| `checkout.recover` | (F15-owned) `recovery_token` | Checkout | Referenced, not defined here |

### 9.11 Public HTTP endpoints (tracking host)

| Endpoint | Purpose |
|---|---|
| `GET /o/{token}.gif` | Open pixel |
| `GET /c/{token}` | Click redirect |
| `GET|POST /u/{token}` | Unsubscribe (RFC 8058 POST one-click) |
| `GET /preferences/{token}` | Hosted preference center |
| `GET /confirm/{token}` | Double opt-in confirmation |
| `GET /s/{token}` | Survey score capture + redirect |
| `GET /v/{token}` | View in browser (renders stored body; 404 after body retention) |
| `POST /hooks/messaging/{channel_config_id}` | Provider delivery/inbound webhooks (signature verified, F24 adapter) |
| `POST /hooks/journeys/{trigger_token}` | Inbound journey webhook trigger (BR-F19-64), optional HMAC header `X-Signature: sha256=…` |
| `GET /t.js` (CDN) | Script-tag build of the SDK core (§9.15) for storefronts without a bundler. JS tracking snippet: `commerce.init({key, consentMode})`, `commerce.track(name, props)`, `commerce.page()`, `commerce.identify({email}|{token})`, `commerce.consent({analytics, marketing})`; first-party cookie `_cx_aid` (13 months), `_cx_sid` session (30 min); queue & batch (flush 2 s / 20 events / `pagehide` via `sendBeacon`); no tracking until consent granted in `required` mode |

### 9.12 Internal (service-to-service) operations

| Operation | Caller | Contract |
|---|---|---|
| `segment.is_member` | F13 | §8.5 |
| `segment.create_system` / `segment.archive_system` | F20 | §2.2 |
| `person.identity_signals` | F20 | §8.1.4 |
| `notification.dispatch` | F14, F18, F13, F20, F24 (any module with transactional needs not covered by events, e.g. F14 tokens) | `{notification_key, subject {type, id}, recipient {customer_id | email | phone | staff}, data, idempotency_key}` |
| `consent.capture` | F14 (registration/checkout opt-in checkbox), F15 | §8.11.1 |
| `profile.get_for_render` | F11 (email recs personalisation) | Profile traits subset |

### 9.13 MCP specifics

- All Admin operations are tools (`segment_create`, `journey_publish`, …). `destructiveHint`: `journey_stop`, `journey_archive`, `journey_delete`, `enrollment_exit`, `segment_delete`, `segment_members_remove`, `broadcast_send_now`, `broadcast_cancel`, `suppression_remove`, `consent_update`, `template_delete`. `readOnlyHint`: get/list/preview/simulate/validate/stats.
- Composite tools:
  - `segment_build_from_description {description}` → proposes a definition (no save) using the grammar + entity lookups; returns preview counts.
  - `journey_create_from_recipe` (+ `journey_simulate`) as above.
  - `journey_explain {id}` → natural-language summary of graph, timings, guards and current stats.
  - `template_draft_copy {template_id, brief, tone, locale}` → returns suggested subject/preheader/body blocks (never publishes).
  - `messaging_health_check` → sender verification, bounce/complaint rates, cap configuration, unsubscribe compliance findings.
- An MCP session cannot send broadcasts, publish journeys or approve draft messages unless the acting user/key holds `messages:send_broadcast` / `automations:publish`; such tools require explicit confirmation in clients that support it.

### 9.14 Sync extension points

None in v1 (rendering and sending are internal). Provider adapters are F24 connector capabilities (§8.12.6), not sync webhooks.

### 9.15 Storefront analytics SDK

Published, versioned client packages (semver; same release train as the Storefront API SDK, F04). They are the supported way to send behavioural events; the HTTP API stays available for anything else.

| Package | Contents |
|---|---|
| `analytics-core` (JS/TS, no framework) | `init({publishableKey, apiHost, consentMode, cmp?})`, `page()`, `track(name, props)`, `identify({email} \| {customerToken})`, `consent({analytics, marketing})`, `reset()` (logout); typed helpers for every standard event (§8.2.5) so property names cannot be misspelled; visitor cookie `_cx_aid` (13 months) and session cookie `_cx_sid` (30 min) as for `t.js`; queue, batch and flush (2 s / 20 events / `pagehide` via `sendBeacon`); `getHeaders()` returning `X-Visitor-Id`, `X-Session-Id`, `X-Consent`, `X-Sdk` for Storefront API calls; captures `gclid`, `fbclid`, `ttclid` and UTM parameters from the landing URL into `context.campaign` |
| `analytics-react` (React ≥ 18) | `<AnalyticsProvider>`, `useTrack()`, `<TrackProductView product=…>`, `<TrackListView list=…>`; automatic `page_viewed` on route change |
| `analytics-next` (Next.js App Router and Pages Router) | Route-change page views, server-side helpers that forward the identity headers on server-side Storefront API calls (so auto-capture works with server rendering), middleware that sets the cookies on first request |
| Consent-manager adapters | Google Consent Mode v2 (`analytics_storage` → analytics, `ad_storage`/`ad_user_data` → marketing), IAB TCF v2.2 (purposes 1 + 8/9/10 → analytics, 1 + 3/4 → marketing), Cookiebot, OneTrust, Usercentrics, custom callback |
| Debug mode | `init({debug: true})` logs every event with its ingestion result (`accepted`, `superseded`, `dropped/consent_missing`, …) to the console and shows it in the dashboard live event debugger |

Rules: the SDK never reads or sends form field contents; `identify` sends an email only when the merchant passes one; the SDK adds `context.sdk {name, version}` to every event; a package version is marked deprecated in tracking health 6 months before it stops being accepted. Mobile apps use the Storefront/track API directly in v1 (native SDKs are out of scope, §1.3).

### 9.16 Campaigns (Admin)

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `marketing_campaign.list` | filter `{state, objective, channel_id, owner_user_id, tags, starts_at range, search}`, sort | connection | `campaigns:read` | | |
| `marketing_campaign.get` | `id` | Campaign + item summaries + derived state + warnings | `campaigns:read` | | |
| `marketing_campaign.create` / `update` | §5.33 fields, `expected_version` | Campaign | `campaigns:write` | `marketing_campaign.created/updated` | `UNIQUE`, `UTM_LOCKED` |
| `marketing_campaign.plan` / `unplan` / `archive` / `unarchive` | `id` | Campaign | `campaigns:write` | `marketing_campaign.updated` (+ `started`) | `REQUIRED`, `UNIQUE` |
| `marketing_campaign.delete` | `id` | ok (links removed, items untouched) | `campaigns:delete` | `marketing_campaign.deleted` | |
| `marketing_campaign.link_items` / `unlink_items` | `id`, `items: [{item_type, item_id, note?}] (≤ 100)`, `move?` | Campaign | `campaigns:write` + item read | `marketing_campaign.updated` | `CAMPAIGN_ITEM_TAKEN`, `NOT_FOUND` |
| `marketing_campaign.launch_check` | `id` | issues §8.18 | `campaigns:read` | | |
| `marketing_campaign.results` | `id`, `range?`, `model?`, `compare_to_previous?` | §8.19 | `campaigns:read` + `analytics:read` | | |
| `marketing_campaign.for_item` | `item_type`, `item_id` | Campaign summary \| null | `campaigns:read` | | |
| `marketing_calendar.list` | `range (≤ 400 d)`, `channel_ids?`, `item_types?` | campaigns + owner `calendar_entries` (promotion start/end, voucher validity, broadcast sends, journey activations, layout/page publishes, earn-rule ranges), each with `campaign_id?`, filtered by the caller's read permissions | `campaigns:read` | | |

MCP composites: `campaign_plan_from_brief` (`brief`, `channel_ids`, `dates?`) returns a proposal only: campaign fields, a draft promotion via F13 `promotion_create_from_brief`, a broadcast outline, segment conditions and layout slots to change (F27 `allowed_actions`); saving uses the owners' create tools. `campaign_report` (`id`) returns results with a short narrative.

---

## 10. Events

### 10.1 Emitted

Envelope per 01 §9. `subject` in parentheses.

| Event | Trigger | Payload (`data`) |
|---|---|---|
| `tracking.event.recorded` (tracked_event) | Accepted ingestion / projection | `{tracked_event_id, name, kind, source, is_trusted, customer_id?, visitor_id?, properties, channel_id?, occurred_at}` — internal bus + webhook (opt-in, filterable by name) |
| `tracking.visitor.identified` (visitor) | Visitor linked | `{visitor_id, customer_id, link_type}` |
| `profile.updated` (customer) | Attribute or tracked trait change | `{customer_id, changes: {"custom.skin_type": ["oily","dry"], "trait.rfm_segment": ["loyal","at_risk"]}}` (PII attrs omitted) |
| `segment.entered` / `segment.exited` (segment) | Membership change | `{segment_id, segment_name, customer_id, source, at}` |
| `segment.evaluated` (segment) | Full recompute finished | `{segment_id, member_count, entered, exited, duration_ms}` |
| `journey.version.published` (journey) | Publish | `{journey_id, version_number, migration_policy, published_by}` |
| `journey.status_changed` (journey) | Status change | `{journey_id, old_status, new_status}` |
| `journey.enrolled` (journey_enrollment) | Enrollment created | `{enrollment_id, journey_id, journey_version, customer_id?, visitor_id?, trigger_type, trigger_event_id?, is_holdout, is_test}` |
| `journey.exited` (journey_enrollment) | Completed or exited | `{enrollment_id, journey_id, status, exit_reason, node_id, converted}` |
| `journey.converted` (journey_enrollment) | Goal met | `{enrollment_id, journey_id, goal_event, order_id?, revenue {amount, currency}?, is_holdout}` |
| `journey.step.failed` (journey_enrollment) | Node failed after retries | `{enrollment_id, journey_id, node_id, node_type, error_code}` |
| `message.queued` / `message.sent` / `message.delivered` / `message.opened` / `message.clicked` / `message.bounced` / `message.complained` / `message.unsubscribed` / `message.failed` / `message.dropped` (message) | Message lifecycle | `{message_id, channel, message_class, customer_id?, source_type, journey_id?, node_id?, broadcast_id?, notification_key?, template_id, ab_variant_key?, status, drop_reason?, bounce_type?, is_machine_open?, url?, occurred_at}` — never full addresses |
| `messaging.consent.changed` (customer) | Consent status change | `{customer_id, channel, topic_id?, topic_key?, old_status, new_status, source, double_opt_in_confirmed_at?}` |
| `messaging.suppression.created` / `.removed` (suppression_entry) | Suppression change | `{channel, address_masked, reason, scope}` |
| `broadcast.started` / `broadcast.status_changed` / `broadcast.completed` (broadcast) | Broadcast lifecycle | `{broadcast_id, status, recipient_count, waves}` |
| `sender_identity.verification_changed` | Verification status change | `{sender_identity_id, domain, old_status, new_status, failing_records[]}` |
| `conversion.attributed` (sales_order) | Attribution written | `{order_id, model, touch_type, message_id?, journey_id?, broadcast_id?, revenue}` |
| `tracking.health_changed` (environment) | Overall tracking-health status changed (§8.2.8) | `{from, to, failing_checks: [key], channel_id?}` |
| `marketing_campaign.created` / `updated` / `deleted` | CRUD, link changes | snapshot incl. item refs |
| `marketing_campaign.started` / `ended` | scheduler | `{ campaign_id, utm_campaign, channel_ids }`; usable as journey triggers |

### 10.2 Consumed

| Event (producer) | Use |
|---|---|
| All registry §4 events with consumer **A** | Projection into timelines (§8.2.6), journey triggers, exit conditions, goals, segment signals |
| `customer.created/updated/deleted`, `customer.merged` (F14) | Profile lifecycle, address-bound consent (BR-F19-75), merge (§8.1.3), erasure (§8.1.5), welcome notification |
| F14 token events (`customer.token.created` kind confirm/reset/magic/otp) or `notification.dispatch` | Account notifications |
| `order.*`, `payment.transaction.*`, `order.fulfillment.*`, `order.return.*`, `order.refunded` (F18/F16) | Notifications, attribution, traits |
| `variant.price_changed`, `variant.back_in_stock`, `stock.low`, `stock.updated` (F07/F10) | Resolver triggers R14–R16, staff low stock |
| `promotion.started/ended/updated` (F13), `gift_card.*`, `voucher.code_redeemed` | R22, R23, coupon-used conditions |
| `loyalty.*`, `referral.*` (F20) | R13, R17, R18; Liquid cache invalidation; `loyalty` segment signals |
| `integration.connection.status_changed` (F24) | Provider health, `staff.integration_error` |
| `payment.dispute.opened` (F16) | Staff notification |
| Owner `*.deleted` for every campaign item type (F13, F19, F20, F11, F21, F27) | Remove campaign link (BR-F19-152) |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `automations:read` | View journeys, recipes, enrollments, stats, attribute/event definitions | Store admin, Marketing manager, Read-only |
| `automations:write` | Create/edit journey drafts, recipes, definitions, test sends, simulations | Store admin, Marketing manager |
| `automations:publish` | Publish/pause/resume/stop journeys, activate recipes, rotate webhook tokens, transactional class | Store admin, Marketing manager |
| `automations:delete` | Archive/delete journeys | Store admin |
| `automations:manage_enrollments` | Manually enroll/exit/move people, API trigger | Store admin, Marketing manager, Customer support (exit only via UI guard) |
| `automations:track_events` | Server-side track/identify/import (secret keys) | Developer keys |
| `segments:read` / `segments:write` / `segments:delete` | Segments | read: Marketing, Support, Read-only; write/delete: Store admin, Marketing |
| `messages:read` | Message log metadata, analytics | Store admin, Marketing, Support |
| `messages:read_content` | Rendered bodies & subjects of individual messages | Store admin, Support |
| `messages:send_broadcast` | Create/schedule/send broadcasts, approve draft messages | Store admin, Marketing manager |
| `messages:send_transactional` | API transactional sends | Developer keys |
| `messages:configure` | Providers, sender identities, topics, caps, settings, notification settings, resend | Store admin |
| `messages:manage_suppressions` | Add/remove suppressions | Store admin, Customer support |
| `messages:manage_consent` | Admin consent changes & imports | Store admin, Customer support (update only) |
| `templates:read` / `templates:write` / `templates:delete` | Templates & layouts | Marketing (all), Support (read) |
| `campaigns:read` | Campaigns, calendar, launch check, results | Store admin, Marketing manager, Catalog manager, Read-only |
| `campaigns:write` | Create/edit/plan/archive campaigns, link items | Store admin, Marketing manager |
| `campaigns:delete` | Delete campaigns | Store admin, Marketing manager |

Notes: people views also require `customers:read` (F14); exports require `customers:export`; order/checkout-affecting nodes require the publisher to hold the target permission (BR-F19-58).

---
## 12. Dashboard UI

### 12.0 Language and MVP screens (03 R-29, R-31)

**Names in this chapter are technical names for the people building it.** What the merchant reads comes from the §8.20 catalog and the word list below. Where §12.1–12.24 quote other on-screen text, this section wins.

#### 12.0.1 Word list

Registered as F26 glossary terms (`ui_glossary_term`). They apply to screens, emails to staff and help texts.

| In code and API | On screen |
| --- | --- |
| `journey` | Automation |
| recipe | Ready-made automation |
| `broadcast` | One-time email |
| `segment` | Audience |
| trigger | Starts when |
| node | Step |
| `condition`, ports `true` / `false` | Check, Yes / No |
| `delay` | Wait |
| enrollment | Customer in this automation |
| `exit_conditions` | Stop early when |
| `goal`, conversion | Result: placed an order |
| `re_entry_policy` | How often can the same customer get this? |
| `include_current_members` | Include customers who already qualify |
| `issue_coupon`, template voucher | Give a discount code |
| frequency cap | Most marketing emails per customer |
| quiet hours, time window | Sending hours |
| `topic` | Type of email |
| suppression | Blocked address |
| hard / soft bounce | Address doesn't work / temporary problem |
| human open | Opened |
| `holdout` *(later)* | Comparison group that gets nothing |
| `ab_split` *(later)* | Test two versions |
| `webhook` *(later)* | Send to another app |

"How often" options: Only once · Each time, with at least [30] days between · Every time.

#### 12.0.2 Technical details

A per-user switch **Show technical details**, off by default. It reveals ids, step keys, event names, the JSON definition and the email code editor. It only adds information and is never the only way to do something. Its texts live in `campaigns.dev.*`.

#### 12.0.3 MVP screens

- *Marketing › Campaigns* has the tabs **Automations · One-time emails · Audiences**. The Campaigns and Calendar tabs arrive with the hub (F19.30, F19.31).
- **Automations:** the standard list page (F25 §12.5): search, a status filter, sortable columns, pages. Columns: name, state, what starts it, customers in it now, orders, revenue, created. A row opens the canvas. *New automation* asks what to start from: an empty one (a name and what starts it, then the canvas) or a ready-made one that has no automation yet. There are no cards above the list.
- **Ready-made setup:** one short form (timing, texts, optional discount) in the canvas's right panel, the steps drawn from the answers as they change, a preview of what customers receive and when, then *Turn on*. Nothing is created until *Save* or *Turn on*, so looking leaves no draft, discount, email or audience behind.
- **Step editor:** the accepted canvas (`../design/admin-ui` §6) with four steps: Send an email, Wait, Check, Give a discount code. How often, when to stop and sending hours are automation settings, not steps. An empty path simply ends.
  - Every automation opens on the canvas. The right panel is always there: the automation's summary, or the form of the selected step. The sidebar is the icon rail while the editor is open.
  - Steps are added from the list on the left (drag onto a line, or click to add after the selected step) and from the "+" on every line and open end. Cards move freely; dragging from an output to a card connects them. Everything done by dragging can also be done by click or keyboard: the step form names where each path goes next.
  - Delete joins the path again when the step had at most one step after it; otherwise it also removes the steps only reachable through it, says how many and offers *Undo*. Undo and redo cover every change to the steps and to where the cards stand.
  - A ready-made automation that is not yet detached shows its setup form in the right panel. A change of the steps or their settings asks first, in plain words, that the short setup stops working for good (BR-F19-67). Moving cards does not ask and does not detach.
- **One-time email:** Audience → Email → Time → Check and send. The last step lists how many will receive it and how many will be skipped, by reason.
- **Audiences:** "match all" or "match any", phrase picker by category, live count, 20 sample customers, who can receive email.
- **Email editor:** eight blocks (§1.4). Personal details are chips such as **First name**; inserting one asks "If we don't know it, write…". The discount block shows the code, its value and its expiry date; **Code expiry date** is also a chip for the subject and text. The footer with unsubscribe link and address cannot be removed from marketing emails.
- **Results:** per automation, step and one-time email. The screen states the rule: "An order counts when the customer clicked an email up to 5 days earlier."

Example, as the merchant reads it:

> **Starts when** a customer leaves items in their cart for 15 minutes
> **1. Send an email** "You left something behind"
> **2. Wait** 1 day
> **3. Give a discount code:** 10 %, valid for 7 days, at most one per customer every 90 days
> – **Got a code:** send "Here's 10 % off your cart", wait 5 days, then send "Your 10 % code expires on 8 March"
> – **No code this time:** send "Your cart is still here", wait 5 days, then send "Still thinking it over?"
> **Stop early when** they place an order · **How often:** each time, with at least 7 days between · **Sending hours:** 08:00–21:00

### 12.1 Navigation (Store dashboard, F25 shell)

`Marketing` section: **Overview · People · Segments · Journeys · Recipes · Broadcasts · Templates · Analytics · Deliverability · Message log**. **Amended (03 R-27):** Journeys and Recipes are the **Automations** tab and Broadcasts the **Broadcasts** tab of *Marketing › Campaigns* (§12.21; routes `/campaigns/automations`, `/campaigns/broadcasts`, old routes redirect); People, Overview and Analytics stay under Marketing; Message templates, Sent messages and Email delivery open from the **More** menu of Campaigns (03 R-32); the F25 nav table is authoritative for placement. `Settings → Messaging` (Providers, Sender identities & domains, Topics & preference center, Frequency caps & quiet hours, Tracking & consent, Sandbox allow-list, Attribution) and `Settings → Notifications` (transactional). `Settings → Customer data` (Attributes, Events, Tracking setup). Sandbox/staging environments show a persistent yellow banner on every Marketing screen: "Sandbox delivery: only allow-listed recipients receive messages".

### 12.2 Marketing overview

- KPI tiles (period selector 7/30/90 d, compare to previous): Attributed revenue (last touch), Goal revenue, Recovered checkouts (R1+R2), Active journeys, Messages sent, Human open rate, Click rate, Unsubscribe rate, Complaint rate (red if > 0.1 %).
- Charts: revenue by journey (stacked bar), messages by channel (line).
- "Top journeys" table (name, entered, conversion rate, revenue, revenue per recipient).
- Setup checklist (until complete): connect email provider → verify domain → set topics → enable order confirmation → activate abandoned cart → install tracking → set frequency caps.
- Alerts strip: unverified/degraded senders, failing journeys (> 5 % step failures), draft messages awaiting approval, plan quota at 80 %/100 %.

### 12.3 People list

Columns: Name, Email (masked w/o permission), Orders, LTV, Last order, Last seen, RFM segment chip, Engagement chip, Email/SMS reachability icons, Loyalty tier. Filters: segment, RFM, engagement, consent status per channel, has active journey, attribute filters (≤ 5 rows of `attribute operator value`), created date. Search: name/email/phone/external ref. Sort: LTV, last order, last seen, created. Bulk actions: Add to static segment, Remove from static segment, Enroll in journey (manual/API journeys), Export (F23, `customers:export`). Saved views (F25). Empty state: "No customers yet. People appear when shoppers register, check out or subscribe." + link to tracking setup.

### 12.4 Person profile

Header: avatar initials, name, email/phone (copy), status chips (guest/registered, test profile toggle), reachability per channel (✔ / ✖ reason tooltip: "Unsubscribed from Promotions on 2026-11-02 via one-click unsubscribe"), timezone & locale, loyalty tier & balance (F20).
Tabs:
1. **Overview** — computed traits grid (orders, LTV, AOV, last order, predicted next order with "overdue" badge, favourite category/brand, RFM, engagement, best send hour), custom attributes (inline editable per type; PII masked), segments (current with entered date), active journeys (node, waiting until), recent orders (F18 links).
2. **Activity timeline** — infinite list merging tracked events, messages (status icon; click opens message drawer with rendered preview if `messages:read_content`), journey enter/exit/convert, segment enter/exit, consent changes, orders. Filters by kind; date jump; "Show raw JSON" per event.
3. **Messages** — table of messages (channel, subject, source, status, opened/clicked, sent at), resend for failed transactional.
4. **Journeys** — enrollments history with exit reasons; actions: exit enrollment, move to node (with confirmation), view step log.
5. **Consent & preferences** — per channel × topic matrix with status, source, date; "Change" (requires `messages:manage_consent`, mandatory note); consent history list with proof (IP masked, consent text); suppression entries for this person's addresses with "Unsuppress" (reason required).
6. **Devices & visitors** — linked visitors (first/last seen, device, first touch UTM), push devices.

### 12.5 Segments list (on screen: Audiences)

Columns: Name, Type (Dynamic/Static/System badge with owner), Members, Reachable email, Trend sparkline (30 d), Status (Ready/Building spinner/Error), Used by (journeys/broadcasts/promotions count), Updated. Filters: type, status, folder, tag, used by. Actions: New segment (dynamic/static/from template: "VIP customers", "Lapsed 90 days", "Never purchased", "Birthday this month", "Cart abandoners 7 d", "High discount affinity"), duplicate, archive (blocked with reasons list if referenced). Empty state with 6 template cards.

### 12.6 Segment builder (on screen: Audience)

- Layout: left — condition tree editor; right — live **size panel** (count, estimated badge, reachable email/SMS/push, 20 sample profiles with "why matched" popover, refresh status), compile warnings.
- Condition row: the **phrase picker** of §8.20 (categories Orders, Products, Customer, Place & language, Emails; search). Slots are edited inside the sentence. Conditions without a phrase are not offered. *(The field–operator–value row that follows is the technical-details view, §12.0.2.)* Type picker (grouped: Profile, Behaviour, Orders, Products, Cart, Consent, Location, Groups & loyalty, Segments, Messages & journeys, Dates) → field picker (attributes searchable with type icons; event names from registry with volume; property pickers from schema) → operator (filtered by type) → value editor (text, number, money with currency, date picker/relative "in the last [7] [days]", multi-select entity pickers with search for products/categories/brands/collections/groups/tiers/segments, enum chips).
- Groups: "All of / Any of" toggle, nest (max depth 4, button disabled with tooltip at limit), "Exclude group" (negate).
- Live count recalculates 800 ms after last change; while > 3 s shows skeleton; errors inline in red under the row (e.g. "We keep activity for 13 months. Choose a shorter period.").
- Footer: Save (name required), refresh mode selector, "Include customers who already qualify" checkbox (default off, with their number, when an automation starts from this audience).
- Static segment view: members table with Add (search customers), Import CSV (mapping dialog: column → email/customer id/external ref; mode add/replace; preview unmatched), Remove selected.
- JSON tab (only with technical details on, §12.0.2): read/write definition with schema validation.

### 12.7 Journeys list (on screen: Automations)

Columns: Name, Status chip, Trigger (icon + text "Checkout abandoned"), Recipe badge, Version, Active enrollments, Entered (30 d), Conversion rate, Revenue (30 d), Last published, Owner. Filters: status, trigger type, recipe, tag, folder. Row actions: Open, Duplicate, Pause/Resume, Stop, Archive. Primary CTA "New automation" → "Use a ready-made automation" (gallery) or "Start from an empty one" (choose what starts it). Empty state: hero "Automate your growth" with top 4 recipe cards (Abandoned cart, Welcome series, Post-purchase, Win-back).

### 12.8 Journey canvas builder

Layout:
- **Top bar**: name (inline edit), status chip, version selector ("Draft (unpublished changes)" / "v3 – published 2 Dec"), Validate (badge with error/warning counts), Test (dropdown: Send test, Simulate, Test enrollment), Settings (journey-level drawer), Publish (primary; disabled with tooltip when errors), overflow (Duplicate, Pause, Stop, Archive, Version history, Export JSON).
- **Left palette** (searchable, drag to canvas): Messages (Email, SMS, Push, In-app, WhatsApp, Viber), Timing (Delay, Wait until, Time window), Logic (Condition, Multi-split, Random split, A/B test), Data (Update attribute, Tag, Customer group, Static segment, Track event, Update metadata), Commerce (Issue coupon, Loyalty points, Order action), Team (Notify staff), Webhook, Exit, Sticky note.
- **Canvas**: vertical auto-layout with manual drag; nodes are cards (icon, name, one-line summary e.g. "Wait 23 hours", "Email: Cart reminder 2 — Promotions"); branches labelled (Yes/No, branch names, "Waited long enough"); drop zones on edges ("+" inserts node on edge); multi-select, copy/paste (within/between journeys of same environment), undo/redo (50 steps), zoom/fit, minimap; keyboard: Del, ⌘C/⌘V, ⌘Z, ⌘S (save draft), `/` focus palette search.
- **Stats overlay** (toggle, published versions): per node entered / waiting now / completed / converted / revenue; per port percentages; A/B node shows variant results & winner badge; heat colouring by drop-off.
- **Right config panel** (on node select): node-specific form (§12.9), common "Skip if" builder, failure handling, step key (technical details only), last 20 executions (published) with links to enrollments.
- **Validation panel** (bottom, collapsible): list of errors/warnings with code text and "Go to node"; nodes with errors get red outline.
- **Trigger panel** (start node): trigger type & config, entry filter builder (segment grammar + `event` property refs), re-entry policy, concurrency key & conflict policy, exit conditions list, goal (event/segment + window + exit on conversion), holdout %, schedule (start/end), audience estimate for segment/schedule triggers ("~12 400 people will enter on activation" with toggle *include current members*).
- **Version history drawer**: versions with publisher, date, change note, enrollments active per version; actions: View (read-only canvas), Diff with draft (added/removed/changed nodes highlighted green/red/amber), Restore as draft.
- **Publish dialog**: change note; migration policy radio (Keep on current version — default for big changes / Move to matching steps / Exit everyone) with counts of active enrollments per node and which nodes are unmapped; confirmation for transactional class & bypass caps.
- **Test drawer**: (a) Send test — pick node, profile search or sample fixture, recipients (prefilled current user email); (b) Simulate — profile, trigger payload editor (prefilled from a real recent event), assumed events list, run → vertical timeline with times ("+1h: Email 1 rendered [preview]", "+24 h: Check → No"), warnings; (c) Test enrollment — test profile, time scale slider (1×, 60×, 1440×), live step log.
- Autosave every 5 s of inactivity; conflict banner if another user saved ("Reload / Overwrite (keep mine)").

### 12.9 Node config panels (key fields & validation messages)

| Node | Fields | Inline validation examples |
|---|---|---|
| Email/SMS/Push/In-app/WhatsApp/Viber | Template picker (with thumbnail, "Create new" → opens builder in side sheet and returns), version (Latest published / pinned vN), sender identity, topic, tracking toggles, UTM overrides, send mode, ignore quiet hours (transactional only), `not_sent` port toggle, preview button with profile selector; Viber: TTL, "Fall back to SMS" toggle + SMS template picker | "This email shows cart items, but the automation doesn't start from a cart."; "Choose the type of email."; "hello@shop.pl isn't confirmed yet." |
| Delay | Mode tabs (Duration / Until date-time / Relative to a date / Until expression); amount + unit; anchor picker from context paths | "You can wait at most 365 days." |
| Wait until | Paths list (add/reorder; condition builder per path; label), timeout amount/unit, "Check immediately on arrival" | "Choose what happens when the wait is over." |
| Time window | Days (weekday chips), from–to, timezone (recipient/store), "Send at best time" toggle + horizon | "End must differ from start" |
| Condition / Multi-split | Condition builder; branch labels; "else" always present | "Branches overlap: Branch 2 can never match" (warning when identical) |
| Random split / A/B | Percent sliders summing to 100; A/B: metric, min sample, decide after, confidence, auto promote; message nodes evaluated | "Percentages must add up to 100 % (now 90 %)" |
| Update attribute / Tag / Group / Static segment | Operations list with attribute picker & typed value (Liquid allowed via `{}` toggle) | "Pet type can hold several values. Add or remove one." |
| Issue coupon | Voucher picker (only vouchers with personal codes, BR-F19-59), expiry (relative/expression), prefix, value override, min spend override, preview "Example: CART-7KQ2M9 · 10 % · expires in 48 h" | "Black Friday uses one shared code. Choose a discount that gives each customer their own code." |
| Loyalty points | Points (+/−), note, expiry days | "Loyalty program is inactive" |
| Notify staff | Channel, kind (notification/task), recipients (users/roles/emails/Slack channel), title/body (Liquid), link target, task due | |
| Webhook | Method, URL (Liquid), headers (secret picker), body editor (JSON + Liquid, sample render), timeout, success statuses, capture paths with test call button ("Send test request" with sample profile) | "URL must use https"; "Private addresses are not allowed" |
| Order action | Action (cancel/add note), reason, notify customer | "Requires trusted trigger"; "You need Orders: cancel permission to publish" |
| Exit | Label | |

### 12.10 Journey analytics view (tab "Analytics" on journey)

Period & version filter; funnel (entered → messaged → clicked → converted); KPI cards (enrolled, active, completed, exited by reason (donut), conversion rate vs holdout with lift & CI badge "Significant" / "Not yet significant", goal revenue, attributed revenue, revenue per enrollment, unsubscribes); per-message table (node, sent, delivered, human opens, clicks, unsubscribes, conversions, revenue); A/B results card; entry rejections by reason (re-entry, concurrency, filter, plan limit); time series of entries & conversions. Export CSV.

### 12.11 Recipe gallery & simplified setup

- Gallery: cards grouped by category (Recovery, Onboarding, Retention, Loyalty, Feedback, Operations, Campaigns) with name, one-line value, estimated impact badge ("Typically recovers 5–15 % of abandoned carts"), requirement status ("Requires loyalty program" with link), state (Not set up / Active / Paused).
- Setup page (per recipe): left — step form generated from `settings_schema` (sections: Timing, Audience, Offer, Messages, Advanced); each message row shows template thumbnail with "Edit content" (opens builder) and enable toggle; right — read-only mini-canvas preview updating live, plus "What customers receive" timeline ("1 h after abandonment: Email 1 …"). Footer: Save draft, Test (simulate with a recent real abandoned checkout), Activate (= publish). For active recipes: stats header, Pause, "Customize in canvas" (confirm dialog: "You won't be able to use the simple setup again").
- Validation: per field (e.g. "Second reminder must be after the first", "Choose a template voucher or disable the coupon").

### 12.12 Broadcasts

List columns: Name, Channel, Status, Audience size, Send time (with "recipient timezone" icon), Sent, Human open rate, Click rate, Revenue. Editor = stepper: (1) Audience — include/exclude segments, optional filter, live reachable count & exclusions breakdown; (2) Content — template picker/builder, sender, topic, promotion link; (3) A/B test (optional) — variants (subject or full content), test %, metric, wait hours; (4) Follow-ups (optional); (5) Schedule — now / date-time / recipient timezone (+ late policy), throttle, quiet hours, cap override (permission); (6) Review — checklist (sender verified ✔, unsubscribe present ✔, audience ✔, test sent ✔ recommended), Send test, Schedule/Send. During sending: progress bar per wave, pause/cancel; after: report with A/B results and follow-up waves.

### 12.13 Templates & email builder

- List: tabs Email / SMS / Push / In-app / WhatsApp / Viber / Layouts & snippets; columns name, key, category, last published, used by, locales (flags with outdated markers). Filters, folders. System templates labelled "Default".
- **Email builder**: left block palette (§8.12.2 catalog) + saved sections; center canvas (desktop/mobile/dark toggle, zoom); right properties panel (block props/styles/visibility conditions); top: subject & preheader fields with Liquid variable picker (`{}` button listing objects available for the chosen "preview context": generic, checkout, order, fulfillment, product, gift card, loyalty), emoji, character count; locale switcher (add locale: copy from default / machine translate (F05 `translation_job`)); Preview mode (choose real profile or fixture, renders with real data, shows Liquid errors inline); Code view (MJML/HTML with Liquid, syntax highlighting, lint); Lint panel (errors: missing unsubscribe for marketing, Liquid syntax, image without alt; warnings: size > 102 KB Gmail clipping, image-to-text ratio > 60 %, links without https, spam-trigger phrases); version history with compare; Publish; Send test.
- SMS editor: body with Liquid picker, segment counter (GSM-7 vs UCS-2 indicator, "This message uses 2 segments"), opt-out text helper, link shortening preview.
- Push editor: title/body/image/deep link/data JSON with iOS/Android previews. In-app editor: layout picker, preview on desktop/mobile page mock, display rules.

### 12.14 Messaging settings

- **Providers**: cards per channel (Email, SMS, Push, WhatsApp, Viber, Slack) listing configs with status, purpose, default flag, rate limit, health (last error); "Add provider" → F24 connector install flow → config form (purpose, rate limit, provider settings, webhook URL to paste with copy button). Test button.
- **Sender identities & domains**: table (from, name, domain, status chip, DMARC policy, default, channels); detail shows DNS records table (type, host, value with copy, status per record, last checked) and "Check now"; guidance text per DNS provider; tracking domain CNAME status.
- **Topics & preference center**: topics list (drag to reorder, name/description per locale, channels, default status, public, DOI); preference center branding (logo, colour, mode hosted/headless URL) with live preview.
- **Frequency caps & quiet hours**: caps list (channel, max/window, applies to, on exceed); quiet hours per channel (time range, days); "Simulate impact" (last 30 d: how many messages would have been dropped/delayed).
- **Tracking & consent**: consent mode, retention, auto-registration toggles, bot filtering, DOI rules per channel/country, publishable keys used for tracking (F04 link), JS snippet with copy, **Live event debugger** (stream of last 100 ingested events in this environment with status accepted/rejected/duplicate and reason; filter by anonymous id/email).
- **Sandbox allow-list** (non-production only): emails, domains, phone numbers; counts of blocked messages last 7 d.
- **Attribution**: windows, attribution event, include transactional, reporting currency.
- **Languages**: per sales channel row — Channel, Mode (*Follow customer language* / *Always send in*), Language select (channel locales only), sample "A Polish shopper on shop.de receives: Deutsch"; links to template locales missing for a forced language (warning "Order confirmed has no de-DE version — falls back to en").
- **Variables**: key/value table with per-locale values (locale switcher), usage count ("used in 7 templates"), copy `{{ vars.key }}` button; deleting a used key → confirm listing templates that will render it empty.

**Implementation note (2026-12-24).** Six tabs, so that lists and forms do not share a page: *Services* (a full-size table grouped by channel), *Addresses*, *Email types*, *Preferences* (form), *Limits* (table; add and edit in a dialog) and *Quiet hours* (form).

### 12.15 Transactional notifications

Grouped table (Account, Orders, Payments, Shipping, Returns, Gift cards, Stock, Reviews, Loyalty, Staff): Name, Trigger description, Channels (toggle per channel), Template (link "Edit"), Status (Enabled / Disabled / Superseded by recipe "Back in stock" link), per-sales-channel override indicator. Detail drawer: enable per channel, template choice, sender, delay, conditions (e.g. high-value threshold per currency), staff recipients, BCC, attach invoice, "Send test" with a recent real order, "Resend for order…". Warning modal when disabling order confirmation (BR-F19-103).

**Implementation note (2026-12-24).** One full-size table with a heading row per group.

### 12.16 Deliverability dashboard

Cards: delivery rate, hard/soft bounce rates, complaint rate (thresholds: green < 0.08 %, amber < 0.3 %, red ≥ 0.3 % with Gmail/Yahoo bulk-sender requirement note), unsubscribe rate, machine-open share; breakdown by mailbox provider; top bounce codes; suppression list growth; sender/domain authentication status (SPF/DKIM/DMARC alignment); one-click unsubscribe compliance (% marketing messages with headers = 100 %). Suppression list screen: search by address, filters by reason/scope/date, add/remove (reason required), export.

### 12.17 Analytics

Messaging overview (§9.9), attribution report (group by journey/broadcast/node/template/channel; columns sent, clicks, attributed orders, attributed revenue, goal revenue, revenue per recipient, holdout lift), cohort chart "Revenue from automations vs. campaigns" (stacked). All exportable; data also exposed to F22 report builder.

### 12.18 Message log & approvals

Message log: filters (status, drop reason, channel, source, date, person), columns (time, recipient (masked), channel, subject, source link, status chip, drop reason tooltip, opens/clicks), detail drawer (events timeline, rendered preview, headers, provider response, resend for transactional failures). Approvals queue (draft_queue messages): grouped by journey node, preview, Approve/Reject selected, auto-expiry countdown (72 h).

### 12.19 Customer data settings

- **Attributes**: list (key, label, type, PII, writable from storefront/customer, status inferred/active, usage); create/edit dialog with type-specific fields; inferred attributes banner "Review 3 new attributes".
- **Events**: schema registry list (name, kind, status, volume 30 d sparkline, last seen, enforcement); detail with properties schema editor (table: property, type, required, constraints) and sample payloads (last 5); actions block/unblock.
- **Tracking setup**: step-by-step for the SDK packages (React/Next.js, plain JS, script tag `t.js`), Storefront API headers, server API (code samples), consent-manager adapter picker, verification ("We received 1 284 events in the last hour ✔").
- **Tracking health** (default tab once events arrive): overall status chip; one row per check (§8.2.8) with value, threshold, 7-day sparkline, status and "How to fix" link; channel selector; per-event table (event, source mix storefront/auto/server, volume 7 d, superseded, consent drops, schema warnings, last seen); SDK versions in use with deprecation badges.
- **Auto-capture**: list of auto-capturable events with a Server / Client / Both selector per event (warning on *Both*: "Events will be counted twice"), master switch, and which Storefront API call records each event.
- **Live event debugger**: stream of the last 200 events for the environment (or one visitor id / session id), with source, ingestion result and raw JSON.

**Implementation note (2026-12-24).** Attributes and events are full-size tables; the event search and kind filter are in the bar above the table.

### 12.20 Global UX rules

- All destructive actions confirm with object name; publishing/sending actions show recipient/enrollment impact numbers.
- PII masking (`a***@gmail.com`) without `customers:read`; rendered bodies hidden without `messages:read_content`.
- AI affordances (F25 assistant/MCP): "Describe a segment" text box in segment builder (calls `segment_build_from_description`), "Explain this journey", "Suggest subject lines" in template editor (never auto-publish).
- Every list supports saved views and CSV export where permitted; timestamps shown in store timezone with tooltip UTC and recipient-local where relevant.

### 12.21 Campaigns area (`/campaigns`)
Tabs **Campaigns** · **Automations** (§12.7–12.11) · **Broadcasts** (§12.12) · **Calendar**. Each tab needs its own read code. Campaigns list: name, state pill, window, channels, objective, owner, items, goal progress, attributed revenue; saved views Active, Upcoming, Ended this quarter; empty state with templates (Seasonal sale, Product launch, Win-back).

### 12.22 Campaign detail
Header with state, window, channels, `utm_campaign` (copy, UTM link builder for ads and social posts). Cards: **Plan** (objective, goal, budget, brief); **Items** grouped by type with each owner's status and schedule, "Link existing…" and "Create new…" (opens the owner's create screen pre-filled with campaign dates, channels and UTM, links on save); **Launch check**; **Results** (KPI tiles, revenue over time, per-item table, model switcher, message-attributed revenue as a separate labelled line).

### 12.23 Marketing calendar (`/campaigns/calendar`)
Month and quarter views; campaign bars by colour; item markers by type; filters per channel and type; conflicts (overlapping promotions of two campaigns in one channel) highlighted.

### 12.24 "Part of campaign" chips
Journey, broadcast and segment screens here, and F13, F20, F11, F21, F27 screens (C-25), show a chip linking to the campaign (`marketing_campaign.for_item`). F25 home widget `campaigns_active` shows active and upcoming campaigns with goal progress and launch-check blockers.

---

## 13. Edge cases & failure modes

| # | Case | Handling |
|---|---|---|
| 1 | Abandoned cart email after the customer already ordered on another device | Exit condition `order.created` (any order) + node-level re-fetch `checkout.status = completed` ⇒ exit before send (BR-F19-54) |
| 2 | Checkout email changes after enrollment | Context re-fetched; message goes to current checkout email if it resolves to the same customer; if it resolves to a different customer, enrollment exits `entry_filter_failed` and the new email may enter separately |
| 3 | Order event arrives before `checkout.abandoned` (out-of-order) | Entry filter of R1 excludes checkouts with `status = completed`; event ordering per subject guarantees most cases |
| 4 | Provider outage | Transient retries; failover config; journeys continue (message queued); alert `staff.integration_error`; messages expire after 24 h |
| 5 | Massive segment rebuild emits 500 k `segment.entered` | Initial build silent by default; rebuild events throttled 5 k/s; journeys triggered by segment entry process asynchronously with rate limit; UI warns before saving definition change on a segment used as a trigger (shows expected entries) |
| 6 | Person unsubscribes while waiting in a marketing journey | Enrollment continues (other channels may be reachable) but marketing message nodes drop `no_consent`; if journey's only channel is unreachable for > 7 d and setting `exit_when_unreachable` (default true) ⇒ exit `unsubscribed` |
| 7 | Template edited while 10 k messages queued | Messages render at dispatch with the version pinned at queue time (message.template_version_id set on queue) — consistent within a send |
| 8 | Coupon issuance fails (F13 down) | Retry 5× over ~9 h; then `failure` port (R1 → email without coupon) |
| 9 | Customer deleted (GDPR) mid-journey | Exit `person_deleted`; queued messages dropped `person_deleted` |
| 10 | Duplicate domain events (at-least-once) | Projection dedupe by `source_event_id`; trigger dedupe by unique `(journey_id, trigger_event_id)` |
| 11 | DST transitions for time windows/date triggers | All local times computed with IANA rules; non-existent local times (spring forward) shift +1 h; ambiguous (fall back) use first occurrence |
| 12 | Unknown timezone | Fallback setting; `timezone_source = fallback` visible in profile |
| 13 | Recipient timezone broadcast started late | BR-F19-121 late policy |
| 14 | Gmail clipping (> 102 KB) | Lint warning; tracking pixel placed early in body to avoid losing opens |
| 15 | Apple MPP inflating opens | Machine-open flag; human metrics default |
| 16 | Security scanners clicking links (and unsubscribe GETs) | Bot-click detection; unsubscribe only on POST or explicit button on GET page (GET shows confirmation, one-click is POST) |
| 17 | SMS to landline / invalid number | Provider permanent error ⇒ `invalid_address` suppression |
| 18 | Customer with two emails merged | §8.1.3 consent merge most restrictive |
| 19 | Journey published with migrate while delay nodes changed | Existing wakeups kept (documented in publish dialog) |
| 20 | Template requires recommendations but F11 times out | Placement fallback; `{% empty %}` branch; never blocks send > 2 s |
| 21 | Loyalty program deactivated while journeys reference loyalty nodes | Nodes fail with `LOYALTY_PROGRAM_INACTIVE` ⇒ failure port/skip; validation error on next publish; alert |
| 22 | Static segment CSV with 1 M rows | F23 bulk job; memberships inserted in batches; events throttled |
| 23 | Clock skew on client events | ±5 min future tolerance; else rejected; server `received_at` used for retention |
| 24 | Plan message quota exhausted | Marketing messages dropped `plan_limit` with banner & staff alert; transactional continue (overage billing per F03) |
| 25 | Webhook node target slow | Timeout ⇒ retry policy; journey continues via `failure` port |
| 26 | Visitor identified as wrong person (shared device, unverified) | Verified identify re-links future events; support can unlink visitor in profile (Devices tab) which re-points events after link time back to the visitor |
| 27 | Back-in-stock with 1 unit and 300 requests | Wave sizing (3 × available) FIFO; remaining requests stay pending for next restock |
| 28 | Price drop followed by price increase within aggregation window | Before sending, products whose current price ≥ old price are removed; if none remain ⇒ `abort_message` |
| 29 | Order cancelled after attribution | Attribution reversed; dashboards net it out |
| 30 | Non-production environment with real customer data cloned (not allowed by BR-F19-133) | Even if imported manually, sandbox allow-list prevents sends |
| 31 | Storefront still sends `added_to_cart` itself after auto-capture is switched to `server` | Client copies return `superseded` (BR-F19-141); tracking health shows the superseded count with a hint to remove the client call |
| 32 | Server-rendered storefront calls the Storefront API without forwarding the shopper's identity headers | No auto-capture (BR-F19-140); tracking-health "Add to cart" check goes to `warning`/`missing` and links to the `analytics-next` header-forwarding docs |
| 33 | API request retried by the storefront after a timeout | Same `request_id` ⇒ same `message_id` ⇒ `duplicate` (BR-F19-142) |
| 34 | Same promotion wanted in two campaigns | Not allowed (BR-F19-149); split the promotion or widen one campaign |
| 35 | Evergreen journey (abandoned cart) linked to a seasonal campaign | Allowed; results count only orders in the results window; UI suggests linking a seasonal copy |
| 36 | Order touched by two campaigns' UTMs | F22 splits credit by model; totals across campaigns never exceed 100 % |
| 37 | `utm_campaign` typo in an ad after start | UTM locked (BR-F19-151); F22 traffic-source rules can map the typo |
| 38 | Linked item deleted mid-campaign | Link removed; past results stay (they come from orders) |

---

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Ingestion | 1 000 events/s sustained per environment (storefront), 5 000/s server; API p95 < 50 ms (accept & enqueue); end-to-end event → journey entry p95 < 10 s, → segment update p95 < 30 s |
| Segments | Single-person evaluation p95 < 20 ms; preview p95 < 3 s (≤ 1 M customers), full recompute ≤ 15 min for 5 M customers; `is_member` p95 < 5 ms |
| Executor | 2 000 node executions/s per shard; wakeup lag p95 < 30 s (≤ 2 min p99); exactly-once side effects via idempotency keys |
| Sending | Email throughput bounded by provider (default SES 50/s, configurable); broadcast of 1 M recipients completes ≤ 2 h when provider allows; render p95 < 150 ms per message (excl. recommendations) |
| Tracking endpoints | Click redirect p95 < 50 ms, open pixel < 30 ms, unsubscribe POST < 1 s, globally CDN-fronted per region |
| Availability | Ingestion & tracking endpoints 99.95 %; executor 99.9 % (backlog drains after recovery; no lost timers) |
| Retention | tracked_event 13 months default (plan 3–25); message/message_event/step executions 13 months; rendered bodies 30 d; consent history customer lifetime + 3 y; suppressions permanent (hash); aggregates forever |
| Security | PII encrypted at rest (addresses, IPs, push tokens); HMAC tokens for all public links; SSRF protection for webhooks; secrets via `secret_ref`; tracking IPs hashed (raw never stored except consent proof); RBAC per §11; audit log for all config changes, publishes, consent admin changes, suppression removals |
| Compliance | GDPR (consent proof, erasure, export via F14), ePrivacy (tracking consent mode), CAN-SPAM (postal address, unsubscribe), RFC 8058 one-click, Gmail/Yahoo bulk sender requirements (SPF+DKIM+DMARC, ≤ 0.3 % complaint, one-click unsubscribe), TCPA/SMS opt-out keywords, WhatsApp opt-in, Viber Business Messages policy (approved sender, promotional only to opted-in users), EU Omnibus prior price in price-drop messages |
| Limits | 500 segments, 200 attributes, 1 000 event definitions, active journeys per plan, 200 nodes/journey, 2 000 templates, 20 cap policies, 10 test recipients, 100 items per sync bulk op |
| Observability | Metrics per environment: ingestion accepted/rejected by reason, executor lag, queue depth per provider, send latency, error rates; traces carry `correlation_id`/`causation_id` across event → enrollment → message |
| Multi-region | All data in environment region (01 T-4); tracking host per region |
| Auto-capture | Adds 0 ms to Storefront API p95 (async hook); ≥ 99.9 % of eligible API calls produce their event within 10 s |
| Campaigns | ≤ 2 000 campaigns per environment, ≤ 200 items per campaign, calendar range ≤ 400 days; `results` p95 < 2 s uncached over 90 days |

---

## 15. Acceptance criteria

**Data layer**
- **AC-F19-01** Given an anonymous visitor with 3 `product_viewed` events, When the storefront calls `events.identify` with a valid customer token, Then the visitor is linked `verified`, the 3 events show `customer_id` in the person timeline within 60 s, and `tracking.visitor.identified` is emitted.
- **AC-F19-02** Given `tracking_consent_mode = required`, When `events.track` is called without `context.consent.analytics = granted`, Then the result is `dropped/consent_missing`, no visitor row is created and nothing is stored.
- **AC-F19-03** Given an event with `message_id = abc` was accepted, When the same `message_id` is sent within 7 days, Then the response status is `duplicate` and only one `tracked_event` exists.
- **AC-F19-04** Given a publishable key, When `events.track` uses name `order.created`, Then it is rejected with `TRACK_RESERVED_NAME`.
- **AC-F19-05** Given `event_definition quiz_completed` with `enforcement = reject` and required `score`, When an event lacks `score`, Then it is rejected `TRACK_SCHEMA_MISMATCH` with `details.missing = ["score"]`.
- **AC-F19-06** Given a customer with orders at day 0, 30, 60, When traits recompute, Then `predicted_next_order_at` = day 90 and `avg_days_between_orders = 30`.
- **AC-F19-07** Given an `order.created` domain event, Then a `tracked_event` with `kind = domain_projection`, `name = order.created` and curated properties exists within 60 s, exactly once even if the domain event is delivered twice.
- **AC-F19-08** Given a customer erasure, When completed, Then profile attributes are deleted, consent rows keep status but no address/IP, messages have no address/body, and an email suppression for the address still blocks sends.

**Segments**
- **AC-F19-10** Given a dynamic segment "viewed category Dogs ≥ 2 times in last 7 d", When a customer's second qualifying view is ingested, Then they become a member within 30 s and `segment.entered` is emitted once.
- **AC-F19-11** Given the same segment, When 7 days pass without views, Then the scheduled recompute removes the customer and emits `segment.exited`.
- **AC-F19-12** Given segment A references B and B references A, When saving, Then `SEGMENT_CYCLE` is returned.
- **AC-F19-13** Given a segment referenced by an active journey, When deleting it, Then `DEPENDENCY` is returned listing the journey.
- **AC-F19-14** Given a new segment matching 50 k customers with `emit_initial_events = false`, When built, Then no `segment.entered` events are emitted and `member_count = 50 000`.
- **AC-F19-15** Given F13 calls `segment.is_member` for a customer during the first build, Then the answer is `false`.
- **AC-F19-16** Given a static segment, When a CSV with 1 000 emails (20 unknown) is imported in add mode, Then 980 members are added and the job reports 20 unmatched rows.

**Journeys**
- **AC-F19-20** Given an active journey with `re_entry_policy = never`, When the person triggers again after completing, Then no enrollment is created and the rejection is counted as `re_entry`.
- **AC-F19-21** Given concurrency conflict `restart`, When a second `checkout.abandoned` arrives for a person with an active enrollment, Then the old enrollment exits `restart` and a new one starts.
- **AC-F19-22** Given conflict `merge`, When 3 price drops for one person arrive within the delay, Then one enrollment exists with `context.events` of length 3 and one email lists 3 products.
- **AC-F19-23** Given a journey with exit condition `order.created`, When the person orders while waiting in a 23 h delay, Then the enrollment exits `exit_condition` within 10 s and the wakeup is cancelled.
- **AC-F19-24** Given goal `order.created` within 7 d with exit on conversion, When the person orders on day 3, Then `converted_at` is set, `journey.converted` emitted, a `journey_goal` attribution row written, and the enrollment exits `goal_reached`.
- **AC-F19-25** Given holdout 10 %, When 10 000 people enter, Then 1 000 ± 100 are holdout, receive no messages/coupons, and lift is reported once both groups ≥ 100.
- **AC-F19-26** Given a node execution is retried after a worker crash, Then exactly one message and one coupon exist for `{enrollment}:{node}:1`.
- **AC-F19-27** Given a draft with an unconnected `condition.false` port, When publishing, Then `JOURNEY_VALIDATION_FAILED` with `JRN_PORT_REQUIRED` and the node id.
- **AC-F19-28** Given a template requiring `checkout` used in a journey triggered by `segment_entered`, When publishing, Then `JRN_TEMPLATE_CONTEXT_MISSING`.
- **AC-F19-29** Given v1 active with 500 enrollments waiting at node `d2`, When v2 (containing `d2`) is published with `migrate`, Then the 500 move to v2 keeping their wake times; with `exit_all` they exit `version_migration`.
- **AC-F19-30** Given a paused journey, When a delay wakeup fires, Then nothing executes and the enrollment resumes at the same node after `journey.resume`.
- **AC-F19-31** Given a birthday journey (−7 d, 09:00) and a customer born Feb 29 in Europe/Warsaw, When the year is non-leap, Then the enrollment starts Feb 21 09:00 Europe/Warsaw.
- **AC-F19-32** Given a recurring schedule every 30 d in recipient timezone, When a run occurs, Then members in Asia/Tokyo and America/New_York are enrolled at 10:00 local respectively, and a member with an active enrollment is skipped.
- **AC-F19-33** Given an inbound webhook trigger with `person_mapping.email`, When a POST with an unknown email arrives and `create_person = false`, Then 202 `person_not_found` and no enrollment.
- **AC-F19-34** Given `journey.simulate` on the abandoned-cart recipe for a profile with cart value 250 PLN, Then the timeline shows email 1 at +1 h, email 2 at +24 h, coupon issued (simulated) and email 3 with coupon at +72 h, and no real side effects occurred.
- **AC-F19-35** Given an `ab_split` with auto-promote after 500 per variant and variant B click rate significantly higher, Then subsequent entrants all take branch B and the node shows "Winner: B".
- **AC-F19-36** Given a webhook node URL resolving to 10.0.0.5, When executed, Then it fails `JRN_WEBHOOK_URL_INVALID` without making the request.

**Messaging**
- **AC-F19-40** Given a marketing email to a customer unsubscribed from topic Promotions, Then the message is `dropped/no_consent` and the journey continues via `not_sent` if connected.
- **AC-F19-41** Given a hard bounce webhook, Then a suppression (scope all) is created and a later transactional order confirmation to that address is `dropped/suppressed`.
- **AC-F19-42** Given a complaint, Then the address is suppressed for marketing, all email topics become `unsubscribed` (source complaint), and a subsequent order confirmation is still sent.
- **AC-F19-43** Given a mail client POSTs to the List-Unsubscribe URL, Then within 1 s the topic consent is `unsubscribed`, `messaging.consent.changed` is emitted, and no login is required.
- **AC-F19-44** Given cap "email max 3 / 7 d (drop)" and 3 marketing emails sent in 5 days, When a 4th marketing email is dispatched, Then it is `dropped/frequency_cap`, while a transactional email is sent.
- **AC-F19-45** Given SMS quiet hours 21:00–08:00 and a recipient in Europe/Warsaw at 22:30 local, Then the SMS is `scheduled` for 08:00–08:15 local.
- **AC-F19-46** Given a staging environment with allow-list `@shop.pl`, When a journey emails `jan@gmail.com`, Then the message is `dropped/sandbox_blocked` and the rendered preview is visible in the message log.
- **AC-F19-47** Given a marketing template without unsubscribe link, When publishing, Then `TEMPLATE_MISSING_UNSUBSCRIBE`.
- **AC-F19-48** Given an email opened by Apple MPP proxy 1 s after delivery, Then `is_machine_open = true`, human open count unchanged, and open-based attribution ignores it.
- **AC-F19-49** Given double opt-in required for DE and a German shopper subscribes, Then status `pending_confirmation`, a confirmation email is sent, and after clicking the link status becomes `subscribed` with proof (IP, UA, time).
- **AC-F19-50** Given a link `https://shop.pl/p/x?utm_source=ig` in a template, When rewritten, Then `utm_source` is preserved, missing UTMs are appended, and the click redirects in < 50 ms with a `clicked` event recorded.
- **AC-F19-51** Given an SMS reply "STOP", Then SMS marketing consent becomes `unsubscribed` and a `stop_keyword` suppression (marketing) exists; "START" reverses it.
- **AC-F19-52** Given a sender identity with DKIM record removed, When the daily check runs, Then status `degraded`, marketing sends fall back to the default verified identity or drop `sender_unverified`, and `staff.integration_error` is sent.
- **AC-F19-53** Given a cart journey with a Viber node and SMS fallback, When the provider reports `RECIPIENT_NOT_ON_VIBER`, Then exactly one SMS is created with `fallback_of_message_id` set, it passes SMS consent/caps/quiet-hours checks, and a second provider report creates no further SMS.
- **AC-F19-54** Given a shopper blocks the store's sender in Viber, When the provider event arrives, Then Viber consent is `unsubscribed` (source `channel_block`), a `channel_blocked` suppression (scope all) exists, and the next Viber message to that phone, transactional included, is dropped `suppressed`.

**Broadcasts**
- **AC-F19-55** Given a broadcast in recipient-timezone mode at 10:00 and late policy `next_day`, When started at 11:30 UTC, Then recipients in UTC−5 receive at 10:00 local same day, recipients in UTC+2 receive next day 10:00 local.
- **AC-F19-56** Given an A/B test 20 % / 4 h / click rate on 50 000 recipients, Then 10 000 receive variants A/B evenly, and after 4 h the 40 000 remainder receive the variant with higher click rate.
- **AC-F19-57** Given a follow-up "resend to non-openers after 48 h", Then only delivered recipients without human open and without an order since send receive it, at most once.

**Notifications, attribution, recipes**
- **AC-F19-60** Given `order.created` delivered twice, Then exactly one `order.confirmation` message exists (idempotency key).
- **AC-F19-61** Given staff user restricted to channel PL, Then they do not receive `staff.new_order` for DE orders.
- **AC-F19-62** Given a click on a journey email 3 days before an order and a broadcast human open 2 h before the same order, Then last-touch attribution credits the journey email (click beats open). *(With an open window of 24 h; the default is 0 since R-31.)*
- **AC-F19-63** Given an attributed order is cancelled, Then attribution status is `reversed` and attributed revenue for that day decreases.
- **AC-F19-64** Given R1 activated with coupon threshold 200 PLN, When a 250 PLN cart is abandoned and not recovered, Then 3 emails are sent at ≈1 h/24 h/72 h, the third containing a unique code bound to the customer, expiring 48 h later; for a 150 PLN cart the third email has no code.
- **AC-F19-65** Given R14 active, Then notification `stock.back_in_stock` is disabled and marked superseded; deactivating R14 offers re-enabling it.
- **AC-F19-66** Given R21 with auto-cancel, When a bank-transfer order stays unpaid 7 days, Then two reminders were sent, the order is cancelled with reason `unpaid_timeout` by actor `automation`, and staff get an in-app notification.
- **AC-F19-67** Given R8 and F20 review rule 50 pts, Then the review email shows "Earn 50 Stars" and points are granted only by F20 on `review.published` (journey does not grant points).
- **AC-F19-68** Given R19 and a detractor score 3, Then a staff task is created with the order link and due in 24 h, and the customer receives the apology email.
- **AC-F19-69** Given R9 with product attribute `replenishment_days = 30`, quantity 2, lead 5 days, delivered on Jan 1, Then the reminder is sent on Feb 25 (60 − 5 days) at the next allowed time window.
- **AC-F19-70** Given a loyalty node granting 100 points executed twice for the same enrollment, Then F20 records one ledger entry (idempotency `jen:{id}:{node}`).

**Tracking capture & health**
- **AC-F19-71** Given `auto_capture.events.added_to_cart = server` and a Storefront API `checkout.lines_add` with 2 lines, `X-Visitor-Id`, `X-Session-Id` and analytics consent, Then 2 `added_to_cart` events with `source = storefront_api_auto` are stored within 10 s; a client `added_to_cart` sent for the same action returns `superseded` and is not stored.
- **AC-F19-72** Given the same `checkout.lines_add` request is retried with the same request id, Then no additional events are stored.
- **AC-F19-73** Given a Storefront API call without `X-Visitor-Id`, Then the operation succeeds and no event is recorded.
- **AC-F19-74** Given an event with a Safari-on-iOS user agent, Then the stored context has `browser_family = safari`, `os_family = ios`, `device_type = mobile` and no raw user agent.
- **AC-F19-75** Given 100 orders in 7 days of which 40 have a session, and threshold 70 %, Then `tracking.health` returns check `orders_linked` = `warning` (40 %), overall `warning`, `tracking.health_changed` is emitted once and admins get one staff notification.
- **AC-F19-76** Given the `analytics-react` SDK with Google Consent Mode v2 reporting `analytics_storage = denied`, Then no event is sent; after the consent manager switches to `granted`, a `page_viewed` for the current page is sent.

**Campaigns**
- **AC-F19-77** Given a planned campaign starting 27 Nov, when the scheduler passes 27 Nov 00:00 store time, then `marketing_campaign.started` is emitted and the state is Active.
- **AC-F19-78** Given promotion P linked to campaign A, when it is linked to B without `move`, then `CAMPAIGN_ITEM_TAKEN`; with `move: true` it moves.
- **AC-F19-79** Given a broadcast linked to campaign `black-friday-27` without its own UTM, when a message link is clicked, then the session's `utm_campaign` is `black-friday-27`.
- **AC-F19-80** Given an order with a campaign touchpoint and a linked voucher redemption, then results count the order once and include its discount in discount cost.
- **AC-F19-81** Given a code-only order (linked voucher, no UTM), then it is included with credit 1.0.
- **AC-F19-82** Given a broadcast scheduled after `ends_at`, then the launch check returns `ITEM_OUTSIDE_WINDOW` and the calendar shows the marker outside the bar.
- **AC-F19-83** Given `/automations` is opened, then the user lands on `/campaigns/automations` with the same filters.
- **AC-F19-84** Given a user restricted to channel PL, then DE-only campaigns are not listed and results include PL orders only.
- **AC-F19-85** Given a linked journey is deleted, then its link disappears and past results remain.
- **AC-F19-86** Given `campaign_plan_from_brief`, then nothing is saved until owner create tools are called.

**Campaigns MVP**
- **AC-F19-87** Given a customer in *Abandoned cart* waiting for email 2, when they order, then no further email is sent.
- **AC-F19-88** Given a customer without a first name and the fallback "there", then the email is sent with "Hi there".
- **AC-F19-89** Given the "ordered before, but not in the last 90 days" audience, then a customer who never ordered is not in it.
- **AC-F19-90** Given a rule created through the API that matches no phrase, then the dashboard shows it as a custom rule and saving other changes leaves it intact.
- **AC-F19-91** Given a shopper registers with the marketing box ticked, then email consent is stored with source, text and time; when it is not ticked, nothing is subscribed.
- **AC-F19-92** Given a one-time email to 1,000 customers of whom 150 reached the limit, then the *Check and send* step says 150 will be skipped and the results list them with that reason.
- **AC-F19-93** Given an email clicked on day 1 and an order on day 4, then the order and its revenue appear for that email; a refund reduces the revenue.
- **AC-F19-94** Given the dashboard language is Bosnian, Croatian or Serbian, then every MVP automation screen contains no banned word and no English text.
- **AC-F19-95** Given *Abandoned cart* with default settings and a cart left on 1 March at 10:00, when the shopper does nothing, then email 1 is sent at about 10:15, email 2 with a code on 2 March, and email 3 with the same code and its real expiry date on 7 March.
- **AC-F19-96** Given a customer who got a code from *Abandoned cart* 30 days ago, when they abandon a cart again, then they get the emails without a discount and no code is issued; after 90 days they can get one again.
- **AC-F19-97** Given the shopper opens the cart link of email 2 on the same or another device, then the cart opens and the code is applied without typing, on another device at the latest when they enter the email address the code belongs to.
- **AC-F19-98** Given the code was used or deactivated before email 3, then email 3 is not sent and the results show why.
- **AC-F19-99** Given a code valid for 3 days and a wait of 5 days before the email that shows it, then publishing shows the warning "The code expires before this email is sent."
- **AC-F19-100** Given the Postgres adapter and the in-memory adapter, when the executor contract suite (EP-7) runs, then both pass with the same interpreter and step handlers, and no module outside the adapter imports its internals.

---

## 16. Build slices

| Slice | Scope | Depends on | Deliverables / ACs |
|---|---|---|---|
| **F19.1** Customer data foundations | `automation_settings`, `customer_profile` (+ backfill), `customer_attribute_definition`, `event_definition` (+ seeds), attribute APIs, profile get/update | F14, F04 core | AC-05 (schema part); Attributes & Events settings screens |
| **F19.2** Tracking ingestion | `visitor`, `tracked_event` (partitioned), Storefront `events.*`, server API, dedupe store, bot filter, consent mode, limits, JS snippet `t.js`, live event debugger | F19.1, F05 (publishable keys/channels) | AC-01..05; Tracking setup UI |
| **F19.3** Domain projection & person timeline | Outbox consumer projecting §8.2.6, `person.timeline`, people list & profile screens (without messages tab) | F19.2, F18, F15, F14 | AC-07; People UI |
| **F19.4** Computed traits | Trait engine (§8.3), RFM, predictions, favourites, engagement, timezone, STO, system RFM segments (after F19.6) | F19.3 | AC-06 |
| **F19.5** Segment grammar & evaluator | Compiler, single-person evaluator, set-query plan, preview API, segment CRUD (dynamic/static), builder UI | F19.3, F19.4 | AC-12, 13; Segment builder UI |
| **F19.6** Segment membership engine | Incremental evaluation, dependency index, scheduled recompute, enter/exit events, static members & CSV, `is_member`, system segments ops | F19.5, F23 (CSV) | AC-10, 11, 14, 15, 16 |
| **F19.7** Providers & sender identities | `messaging_channel_config`, `sender_identity`, DNS verification jobs, tracking domain, F24 adapter contract (email: SES/Postmark/SMTP first; SMS: Twilio; push: FCM/APNs) | F24 | AC-52; Providers & Senders UI |
| **F19.8** Consent, topics, suppression | `subscription_topic`(+translation), `messaging_consent`, `messaging_consent_event`, `suppression_entry`, capture/DOI, unsubscribe & RFC 8058, preference center (hosted + storefront ops), SMS keywords | F19.7 | AC-43, 49, 51; Topics & preference UI |
| **F19.9** Templates & Liquid | `message_template`(+version), Liquid sandbox with objects/filters/tags, layouts/snippets, locales, lint, preview, test send (code editor UI) | F19.1, F11 (recs op; stub allowed), F09 | AC-47 |
| **F19.10** Visual email builder | Block catalog → HTML compiler, builder UI, SMS/push/in-app editors | F19.9 | Builder UI ACs (lint, preview) |
| **F19.11** Send pipeline & tracking | `message`, `message_event`, eligibility checks, caps (`frequency_cap_policy`), quiet hours, sandbox, routing & rate limits, retries, delivery webhooks, open/click tracking, MPP/bot detection, `message_daily_stat`, message log UI, deliverability dashboard | F19.7, F19.8, F19.9 | AC-40..48, 50 |
| **F19.12** Transactional notifications | `notification_setting`, catalog & seeded templates (all locales), staff notifications (F25 inbox, Slack), `notification.dispatch`, notifications settings UI | F19.11, F18, F14, F25 | AC-60, 61 |
| **F19.13** Journey model & validation | `journey`, `journey_version`, graph schema, draft/publish/versioning APIs, validator (§8.9), version diff | F19.6, F19.9 | AC-27, 28 |
| **F19.14** Journey executor core | `journey_enrollment`, `journey_step_execution`, `scheduled_wakeup`, `journey_node_stat`, triggers (event, segment, api, manual), entry pipeline, re-entry, concurrency, exit conditions, goals, holdout, delay/condition/splits/exit nodes, pause/stop, migration | F19.13 | AC-20..26, 29, 30 |
| **F19.15** Journey action nodes | Message nodes (via F19.11), webhook, update_attribute, tag, customer_group, static_segment, issue_coupon (F13), loyalty_points (F20), notify_staff, update_metadata, order_action, track_event, draft approvals | F19.14, F19.11, F13, F20 (stub ok) | AC-36, 70 |
| **F19.16** Advanced timing & triggers | date_attribute, recurring_schedule, inbound webhook trigger, wait_until, time_window (+STO), ab_split winner selection, audience resolvers (§8.6.2) | F19.14, F19.4, F10, F15, F07 | AC-31..33, 35 |
| **F19.17** Test & simulate | test_send, simulate engine (virtual time), test enrollments with time scale, sandbox allow-list UI | F19.15, F19.16 | AC-34, 46 |
| **F19.18** Journey canvas UI | Canvas, palette, config panels, validation panel, version history/diff, publish dialog, stats overlay, analytics tab | F19.13..17 | UI ACs |
| **F19.19** Broadcasts | `broadcast`, audience snapshot, tz scheduling, throttling, A/B, follow-ups, broadcast UI | F19.11, F19.6 | AC-55..57 |
| **F19.20** Attribution & analytics | `conversion_attribution`, last-touch & goal models, reversal, holdout lift, analytics APIs & dashboards, F22 feed, F25 home widgets | F19.11, F19.14, F18 | AC-62, 63 |
| **F19.21** Recipes framework + R1–R8 | Catalog, compile, settings forms, seeded templates (locales), gallery & setup UI, notification supersede | F19.15..20 | AC-64, 65, 67 |
| **F19.22** Recipes R9–R23 | Remaining recipes incl. staff weekly digest, survey endpoints, sunset policy, R22 broadcast pattern | F19.21, F20, F22 | AC-66, 68, 69 |
| **F19.23** In-app, push, WhatsApp & Viber channels | `push_device`, storefront inbox ops, in-app display rules, web push (VAPID), WhatsApp templates, Viber sender names, rich messages & SMS fallback | F19.11 | Channel ACs, AC-53, 54 |
| **F19.24** MCP composite tools & merge | `segment_build_from_description`, `journey_explain`, `template_draft_copy`, `messaging_health_check`; merge handlers (§8.1.3, §8.1.5; erasure is in F19.35) | F19.6, F19.14 | AC-08 |
| **F19.26** Auto-capture & enrichment | `automation_settings.auto_capture`, F04 gateway post-response hook, capture table §8.2.7 for F15/F22/F07 ops, `superseded` result, `storefront_api_auto` source, browser/OS families, Auto-capture settings UI | F19.2, F04 gateway hooks, F15 storefront ops | AC-71..74 |
| **F19.27** Tracking health | `tracking_daily_stat`, health checks §8.2.8 (F22 session-link coverage stubbed until F22.26), `tracking.health/stats` ops, `tracking.health_changed`, Tracking health UI, live debugger filters | F19.26, F25 notifications | AC-75 |
| **F19.28** Storefront analytics SDK | `analytics-core`, `analytics-react`, `analytics-next`, consent-manager adapters, debug mode, `t.js` rebuilt from core, docs; used by the reference storefront (90 §B5) | F19.26 | AC-76; reference storefront passes all tracking-health checks |
| **F19.25** Channel languages & template variables *(v1.1)* | `automation_settings.channel_locale_policy` and `template_variables` (validation, audit), BR-F19-82 forced-locale branch in the renderer, `{{ vars.* }}` Liquid object with per-locale values, variable picker entry in the builder, §12.14 *Languages* and *Variables* tabs incl. missing-locale warnings and usage counts | F19.9 templates, F19.11 | German channel set to *Always de-DE* renders German for a `pl` profile; deleting a used variable lists affected templates |
| **F19.29** Campaign core & links | `marketing_campaign`, `marketing_campaign_item`, CRUD, plan/archive, lifecycle scheduler, link/unlink with owner summaries (C-25), `for_item`, events, permissions | F19.13, F19.19, F13.3 | AC-77, 78, 85 |
| **F19.30** Campaigns area & UTM inheritance | Nav regroup with redirects (R-27), §12.21–12.22, "Create new…" pre-fill, `{{campaign.utm_campaign}}` in `utm_defaults` | F19.29, F19.18, F25 | AC-79, 83 |
| **F19.31** Calendar & launch check | Owner `calendar_entries`, §8.18, §12.23, home widget | F19.29 | AC-82 |
| **F19.32** Campaign results | §8.19 over F22 attribution and owner stats; results card | F19.29, F19.20, F22.15/F22.27 (sessions; M5), F13 stats | AC-80, 81, 84 |
| **F19.33** Campaign MCP composites | `campaign_plan_from_brief`, `campaign_report` | F19.29, F13/F27 composites | AC-86 |
| **F19.34** Plain-language layer | Phrase catalog and contract tests (§8.20), `campaigns` message namespace, word list as F26 glossary terms, banned-word and coverage checks, *Show technical details* switch, *Campaigns* area shell with the MVP tabs (§12.0.3); rewording of the messaging and template screens already built | F26, F25, F19.9 | AC-90, 94 |
| **F19.35** Ready for marketing | `accepts_marketing` from registration and checkout saved through `consent.capture` with proof (03 C-28); hosted preference page that can change topics, with branding; BR-F19-75; erasure of F19 customer data; message log, deliverability and message-limit screens; email limit active and quiet hours on for new environments (BR-F19-163, 164) | F19.8, F19.11, F19.12, F14, F15 | AC-91, AC-08 (erasure) |

Parallelisation: the campaigns MVP (§16.0) comes first, in the order F19.35 ∥ F19.34 → (F19.5 ∥ F19.10 ∥ F19.13–F19.15) → (F19.19 ∥ F19.20 ∥ F19.18) → F19.21, all part 1. For the full scope: after F19.1, tracks {F19.2→F19.3→F19.4→F19.5→F19.6}, {F19.2→F19.26→(F19.27 ∥ F19.28)} and {F19.7→F19.8} and {F19.9→F19.10} run in parallel; F19.11 joins them; journeys (F19.13+) need F19.6 & F19.9.

### 16.0 Parts of split slices (03 R-29)

Part 1 of these slices is the campaigns MVP; part 2 is the rest of the row above. A part 1 depends only on what is listed here, not on the row's full dependencies.

| Slice | Part 1 (MVP) | Part 1 needs | Done when (part 1) |
|---|---|---|---|
| F19.5 | *Audiences*: stored definitions, compiled on demand; F14 rules through `customer.match_rules`, plus consent, purchases (F18 `order.customers_by_purchase`) and email activity; count, samples; daily comparison for audiences that start an automation | F19.34, F19.35, 03 C-28 | AC-89, 90 |
| F19.10 | *Email editor*: eight blocks, personal-detail chips with fallback, discount block with expiry date and code in the cart link, phone and desktop preview | F19.9, F19.34 | AC-88, 97 (link) |
| F19.13 | *Model*: versions, graph schema and validator for the MVP triggers and nodes | F19.9 | AC-27, 28 for MVP nodes |
| F19.14 | *Engine*: event and audience triggers, entry, re-entry, waits, condition, exit conditions, goal, pause and stop, per-step counts, `JourneyExecutor` port with rules EP-1…EP-7 | F19.13 part 1, F19.5 part 1 | AC-87, 100 |
| F19.15 | *Steps*: `send_email`, `issue_coupon` | F19.14 part 1, F19.11, F13 personal codes | one code on re-execution; AC-96, 98, 99 |
| F19.19 | *One-time emails*: four-step flow, schedule in store time, pause and cancel | F19.5 part 1, F19.10 part 1 | AC-92 |
| F19.20 | *Results*: last-click orders and revenue, cancellations and refunds; default of `attribution_open_window_hours` changed to 0 | F19.11, F18 | AC-93 |
| F19.18 | *Step editor*: canvas with the four steps, problems list, test email, simplified publish dialog | F19.13–F19.15 part 1, F19.34 | §12.0.3 |
| F19.21 | *Four ready-made automations* (§8.15.0) with setup forms and seeded emails; default flow of *Abandoned cart* | all of the above, F15 cart link with code (03 C-02) | AC-87, 94, 95, 97 |

One-time emails and automations do not depend on each other, so either can ship first.

### 16.1 Implementation notes

**F19.1 (customer data foundations)**

- Tables `automation_settings`, `customer_profile` (PK `customer_id`, no own public id), `customer_attribute_definition` and `event_definition` (`evd_`) live in `packages/db/src/schema/automations.ts`. The settings row is created on first use; creating it seeds the standard events (§8.2.5), the domain projections (§8.2.6) and the `tags` string-list attribute.
- `customer_profile` is created three ways: the worker consumer `automation` on `customer.created`, lazily on the first profile write, and the hourly job `automations.profile_backfill` (cross-environment reason `automation_profile_backfill`).
- **Stand-in:** the API reads customers through the `CustomerDirectory` port (`apps/api/src/automations/ports.ts`). `find` uses F14's `findCustomer`. `byId` and `withoutProfile` (the backfill scan) still query the `customer` table directly until F14 offers a by-id lookup and a paged id export (`customer.list_ids`). Replace them when F14 has these.
- `event_definition` ops address a definition by `evd_…` or `name:<event name>`. `event_definition.validate` and the exported `enforceEventSchema` return or raise `TRACK_SCHEMA_MISMATCH` with `details.missing / mismatched / unknown`, sorted by property name (AC-05, schema part). Ingestion (F19.2) calls `enforceEventSchema`.
- The attribute data type is locked once any profile stores a value (`is_type_locked` in the output). Values of a PII attribute are left out of `profile.updated` changes.
- The Admin screen is `/settings/customer-data`, with Attributes and Events tabs and nav node `customer_data` (`automations:read`). The event schema editor and sample payloads come with F19.2. The lists load the first 100 rows.

**F19.7 (providers & sender identities)**

- Tables `messaging_channel_config` (`mcc_`) and `sender_identity` (`sid_`) live in `packages/db/src/schema/messaging.ts`. Added columns: `messaging_channel_config.tracking_domain_checked_at` and `sender_identity.status_changed_at` (start of the §7.6 72 h windows). Each `dns_records` entry also carries `required`; only `tracking` records from the provider are optional.
- A config binds an F24 connection; the provider and the channel follow from the connection's definition (`amazon_ses` → `ses`, `smtp`, `twilio_sms` → `twilio`, `postmark`, `sendgrid`, `mailgun`, `vonage_sms` → `vonage`, `fcm`, `apns`, `onesignal`, `meta_whatsapp` → `whatsapp_cloud`, `twilio_whatsapp`, `infobip_viber`, `vonage_viber`, `slack`). A connection of another channel is `INVALID` (`channel_mismatch`). `platform_email` / `platform_sms` stay in the enum for the managed sender extensions; no definition maps to them yet. The first config of a (channel, purpose) is the default; setting `is_default` moves the flag. Default rate limits: SES 14/s, SMTP 5/s, Twilio 1/s, others 10/s.
- `messaging_channel_config.test` runs the F24 `health_check`, writes `health` and sets status `error` (or back to `active`). It answers `{ok, error, config}` instead of raising `PROVIDER_ERROR`, so the recorded health is not rolled back; it sends no test message (test sends come with F19.9 templates).
- Email DNS records (§5.20): when the bound config's connection has `email.domains`, its `create_domain` records (DKIM, SPF, return path) are used; otherwise an ownership TXT `_commerce-verification.<domain>`, an SPF record (`include:` from config `settings.spf_include`) and, with `settings.dkim_selector`, the relay's DKIM key. A `_dmarc` TXT is always required; its policy is reported in `dmarc_policy`. Without a provider domain API and without a selector, DKIM cannot be checked (BR-F19-88 then rests on SPF + DMARC).
- Verification (§7.6) uses the `DnsResolver` port (system resolver; fakes in tests). A lookup error other than "no record" leaves the identity unchanged. A record never seen is `pending`, one that disappeared after being seen is `failed`. `sender_identity.verify` answers with the identity (`dns_records[].status` names what is missing) rather than raising `DOMAIN_VERIFICATION_FAILED`, so the check result is kept. SMS and WhatsApp senders are `verified` on create (registered with the provider account); Viber identities stay `pending` until F19.23 adds the provider check.
- Job `automations.sender_verification` (worker schedule every 15 min, cross-environment reason `sender_identity_verification`): pending identities every run, verified and degraded ones after 24 h; pending tracking domains every run, verified ones after 24 h (a lost CNAME sets `failed`). Changes emit `sender_identity.verification_changed`; `degraded` (and degraded → `failed`) goes to the `SenderAlertSink` port as `staff.integration_error`, which F19.12 dispatches as that staff notification (at most one per identity, status and day).
- `resolveSender(channel, class, id)` (`apps/api/src/automations/messaging.ts`) is the AC-F19-52 rule for F19.11: marketing needs `verified`, else the default verified identity, else `sender_unverified`; transactional may still use a `degraded` one.
- The tracking host a tracking domain must CNAME to is `TRACKING_HOST` (default `t.commerce.example`).
- The F24 `email` and `sms` method contracts (§9.6.5) are registered by `apps/api/src/integrations/messaging-contract.ts`.
- **Not yet:** F19 does not register a `ConnectionReferences` source with F24, so deleting a connection used by a config is not blocked (BR-F24-07); `webhook_signing_secret_ref` is not set (F24.13; F19.11 webhooks verify through the connector). Admin screen `/settings/messaging` (Providers, Sender identities & domains tabs; nav node `messaging`).

**F19.8 (consent, topics, suppression)**

- Tables `subscription_topic` (`stp_`), `subscription_topic_translation`, `messaging_consent`, `messaging_consent_event` and `suppression_entry` live in `packages/db/src/schema/messaging.ts`. Differences from §5.24–5.26: `messaging_consent.address` and `suppression_entry.address_encrypted` are not stored (the per-environment HMAC `address_hash` binds consent to its address, `address_masked` is kept for display); `messaging_consent_event.actor` is `actor_type`/`actor_id`; `suppression_entry.removed_by` is `removed_by_type`/`removed_by_id`. Consent sources add `address_changed` and `double_opt_in_expired`. Suppression entries have no public id: they are addressed by `(channel, address | address_hash)`. Email addresses are hashed lower-cased.
- The six system topics are created on first use of the environment's topics: `newsletter` and `promotions` with `default_status = opted_in`, the others `opted_out`. A topic key never changes (also for custom topics). `subscription_topic.get` takes `stp_…` or `key:<key>`.
- Operation names: the storefront `unsubscribe` of §9.10 is `consent.unsubscribe`; admin `consent.update` is `POST /consent/update`, `consent.history` is `GET /consent/history`. `consent.list/history` are cursor lists. `suppression.list` takes `channel, reason, address, include_removed`. `consent.import` (F23) is **not yet** built.
- Signed links (`apps/api/src/automations/consent-tokens.ts`): `v1.<base64url json>.<base64url HMAC-SHA256>` with kinds `u` (unsubscribe, no expiry), `p` (preferences, 90 d), `c` (double opt-in, 7 d), keyed per environment from `MESSAGING_TOKEN_KEY`. The token carries the environment, because the tracking host serves every environment; §8.11.2's 22-character token cannot carry it. F19.11 mints the `u`/`p` tokens per message (with `m` = message id).
- Tracking host (§9.11): `POST /u/{token}` (RFC 8058 one-click, 200 with no body, source `list_unsubscribe`), `GET /u/{token}` (unsubscribes, source `unsubscribe_link`, then the hosted page or a 302 to the headless URL with a fresh preferences token), `GET /confirm/{token}` and `GET /preferences/{token}` are served by `TrackingHostController` (not operations, like the media host). The hosted preference page is read-only (statuses per topic and "Unsubscribe from all marketing" links) and unbranded; toggling topics on the hosted page, the 30-minute "Undo" and branding (logo, accent colour) are **not yet**. Page texts are F26 messages `automation.consent_page.*`.
- Capture (§8.11.1, `captureConsent`): `consent.subscribe` finds the customer by email or creates a guest profile through F14 `customer.resolve_for_order` (so the guest's `source` is `checkout_guest` until F14 offers a sign-up source); an SMS sign-up needs an existing customer with that phone. Double opt-in applies by `automation_settings.double_opt_in[channel]` and the request's `country` (no country: only `always` rules apply) or the topic flag. The confirmation goes to the `ConsentNotifications` port, which F19.12 sends as notification `consent.double_opt_in_confirmation`; at most one per customer, channel and 24 h. Job `automations.consent_expiry` (hourly, cross-environment reason `consent_double_opt_in_expiry`) resets pending consents after 7 days.
- `marketingConsentGiven(customer, channel, topic)` is the BR-F19-72/73 consent check for the F19.11 eligibility pipeline; `activeSuppression(channel, hash)` the suppression check. `handleSmsKeyword` implements BR-F19-79 (STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, NIE, STOPP / START, UNSTOP; not yet configurable per store) for the F19.11 inbound SMS webhook.
- **Not yet:** BR-F19-75 (consent reset when F14 changes the email or phone), F14 `customer.register` `accepts_marketing` → `consent.capture` (F14 has to call it), erasure/merge handling (F19.24). Admin screen: Settings › Messaging › *Topics & preference center* tab (topic list with reorder, archive, create/edit dialog; preference center mode, headless URL, global unsubscribe, one-click scope). Topic translations are API-only for now.


**F19.9 (templates & Liquid rendering)**

- Tables `message_template` (`tpl_`) and `message_template_version` live in `packages/db/src/schema/message-templates.ts`. `published_by` is `published_by_type`/`published_by_id`; `compiled` stays null until F19.10 (MJML). Lint findings carry `message_key` (F26 `automation.template_lint.<code>`) next to the English `message`.
- Rendering (`apps/api/src/automations/liquid.ts`, LiquidJS 10.31.0, 04 §9): strict filters, own-property access, 500 ms render limit, no filesystem (`include`/`render`/`layout`/`block` are refused, snippets come from published snippet templates through `{% snippet 'key' %}`, depth ≤ 5), `for` loops ≤ 500 iterations per render, output ≤ 512 KB, `{% abort_message %}` and `{% recommendations %}…{% empty %}…{% endrecommendations %}`. Filters of §8.7 are built except `replenishment_due_at`; `short_link` returns the URL unchanged (SMS short links are not yet built, see F19.11). Store data comes from F07 `store_settings.get` (sample store when not configured); recommendations go through the `RecommendationSource` port (F11 stub: none).
- Editor: only `editor: code` (HTML with Liquid). `visual` is refused with INVALID `editor` until F19.10, as is MJML (lint `mjml_unsupported`). Layouts and snippets are email only. `template.update` (above) edits the template's name and settings; `template.preview` is `POST /template/{id}/preview`, `template.versions` is `GET /template/{id}/versions`.
- Lint: `liquid_syntax`, `missing_subject`, `missing_unsubscribe` and `missing_address` (BR-F19-77, body or layout), `layout_missing_content`, `default_locale_missing`, `snippet_unknown`, `mjml_unsupported` are errors; `missing_alt`, `insecure_link`, `gmail_clipping`, `sms_opt_out_missing` warnings. Spam-word and image-ratio checks are **not yet**.
- `template.test_send` sends email and SMS only, through the F24 connector of the default channel config (`send_email`/`send_sms`) with a `[TEST]` subject prefix, and returns per-recipient results instead of message rows (F19.11 adds `message`). Allowed recipients: the environment's sandbox allowlist (emails, domains, phones) or active staff of the organization (`StaffDirectory` stand-in until F01 offers an operation).
- **Not yet:** persistent variables (F19.25), usage checks when a snippet is deleted, device previews (`device` is accepted and ignored). Admin: Messaging › Templates list (channel tabs, Layouts & snippets) and the code editor (per-language fields, checks panel, preview with sample data in a sandboxed frame, save draft, publish, send test, archive).

**F19.11 (send pipeline & tracking)**

- Tables `message` (`msg_`), `message_content`, `message_event`, `frequency_cap_policy` (`fcp_`) and `message_daily_stat` live in `packages/db/src/schema/messages.ts`. They differ from §5.21–5.30 in these ways:
  - The tables are **not partitioned yet**.
  - The rendered body is kept in `message_content` (deleted after `message_body_retention_days` by job `automations.message_content_purge`, hourly). `body_storage_key` is not used.
  - `to_address` is sealed per environment (AES-256-GCM, key derived from `MESSAGING_TOKEN_KEY`), and `to_address_hash` is used for lookups.
  - There are added columns: `render_data` (the trigger payload, used for resend), `send_options` (track_opens/track_clicks/ignore_quiet_hours/bypass_frequency_caps/bcc/reply_to) and `recipient_domain_group` (gmail/outlook/yahoo/other, for deliverability).
  - `message_daily_stat` also keys on `template_id`. Its day is the environment's `default_timezone_fallback`, else UTC.
- Pipeline (`apps/api/src/automations/sending.ts`):
  - `enqueueMessage` is idempotent on `idempotency_key`. `MessageDispatcher.dispatchOne` applies §8.13 in this order: sandbox (BR-F19-130; the rendered body is still stored for preview) → marketing paused → deleted person → address → suppression → consent → sunset → caps → quiet hours → channel/sender → render → rate limit → send.
  - Job `automations.message_dispatch` (worker schedule every 5 s, cross-environment reason `message_dispatch`) sends due queued and scheduled messages.
  - Transactional messages ignore quiet hours unless `send_options.ignore_quiet_hours === false` (BR-F19-71 wins over the §8.13 pseudo-code).
  - Caps count `sent`/`delivered`/opened… messages in the window, plus messages queued earlier for the same person and channel.
  - Retries use a backoff of 30 s, 2 m, 10 m, 1 h and 4 h. A permanent `RECIPIENT_INVALID`/`OPTED_OUT` adds a suppression.
  - Rate limits are an in-memory token bucket per config and API instance.
- Tracking:
  - Tokens are a compact HMAC (kind `o` open, `c` click, `v` view-in-browser; environment, message and link index; `message-tokens.ts`).
  - The tracking host serves `GET /o/{token}.gif` (always the GIF), `GET /c/{token}` (302 to the tracked link; an invalid token answers 404 rather than redirecting to the store) and `GET /v/{token}` (the stored body, 404 after retention).
  - Links are rewritten per BR-F19-85: UTM parameters are added, at most 200 links are tracked, and `data-notrack`, non-http and tracking-host links are skipped. Marketing email gets `List-Unsubscribe` and `List-Unsubscribe-Post` with a per-message `u` token. An unsubscribe through a message token marks the message `unsubscribed_at`.
  - Machine opens (BR-F19-86): Apple's 17.0.0.0/8 range, a bare `Mozilla/5.0` UA, image proxies, or an empty UA within 2 s of delivery. Bot clicks (BR-F19-87): scanner UAs, under 2 s after delivery, or every link clicked within 1 s.
- Delivery webhooks are `POST /hooks/messaging/{mcc_id}`, a raw Fastify route like the F16 payment webhook, because F24.5 is not built. They go through the config's F24 connector `verify_webhook` (401 when invalid) and `parse_webhook`, and SNS subscriptions are confirmed (`sns.*.amazonaws.com` only).
  - Event effects: bounces (hard/provider_global suppress at once; 3 soft bounces in 7 days → `soft_bounce_repeated` for 7 days), complaints (marketing suppression plus channel and topic unsubscribe, source `complaint`), failures, and inbound SMS keywords (`handleSmsKeyword`).
  - SMS sends pass `status_callback_url` to that route.
- Operations: `message.list/get/resend`, `message.send_transactional` (`POST /message/send-transactional`; `RECIPIENT_NOT_REACHABLE` when the customer has no address on the template's channel), `frequency_cap_policy.*` (the three §5.27 defaults are seeded inactive on first use, at most 20), `analytics.messaging_overview` and `analytics.deliverability` (GET). `message.list` filters on the messaging `channel`, which replaces the list's sales-channel field.
  - Addresses are masked without `customers:read`. Subject and body need `messages:read_content`.
- **Not yet:**
  - the `mtk` identify parameter on clicks;
  - SMS short links;
  - provider `daily_quota` and failover to a second config;
  - the journey `not_sent` notification (F19.14);
  - push/in-app/WhatsApp/Viber delivery (dropped `channel_not_configured` until F19.23);
  - `template.test_send` still creates no message rows;
  - the Admin screens (message log list and detail, deliverability dashboard, frequency caps tab in Settings › Messaging); the operations are there for them.

**F19.12 (transactional notifications)**

- Catalog (§8.16) in `packages/contracts/src/notifications.ts` (`NOTIFICATION_CATALOG`: key, group, audience, trigger events, channels with their defaults, message class, render subject, F05 alert type for staff keys). `notification_setting` (§5.28) lives in `packages/db/src/schema/notifications.ts`; a row exists only for a changed setting (no row = catalog default), unique per `(notification_key, channel, sales_channel_id)`. `staff_recipients` and `bcc_emails` are columns, `superseded_by_journey_id` has no foreign key until F19.14.
- System templates are seeded lazily per environment (first list, update or dispatch), one per notification and channel (email always; SMS/push when the catalog lists them; staff notifications use the email template for in-app and Slack too) with key `ntf-<key>-<channel>`, `is_system`, `system_key` = notification key and a published version 1 with `en`, `bs`, `hr` and `sr` contents (`sr` in Latin script) from `apps/api/src/automations/notification-templates.ts`. Marketing-class entries (`review.request`) carry the unsubscribe link and store address (BR-F19-77). `template.reset_to_default` publishes the seed as a new version.
- Events reach the API through the worker: the `automation` consumer subscribes to every catalog trigger and stores the event as a pending `notification_trigger` row (primary key environment + event id, so a duplicate delivery is a no-op); job `automations.notification_dispatch` (every 5 s, cross-environment reason `notification_dispatch`) handles ≤ 100 pending rows per environment, up to 5 attempts. Idempotency key per message `ntf:{key}:{event_id}:{recipient}:{channel}` (BR-F19-101, AC-F19-60); manual sends use `ntf:{key}:manual:{uuid}:{channel}`.
- Dispatch (`dispatchNotification` in `apps/api/src/automations/notifications.ts`): effective setting (sales-channel override, else store row, else default), `superseded_by_journey_id` skips, conditions (`min_order_total` per currency, `payment_method_types` from the event's `payment_method_type`), delay → `scheduled_for`, BCC through `send_options.bcc`. Customer notifications go through `enqueueMessage` with `source_type = notification` and the order's `customer_locale` (BR-F19-105); not-yet-delivered messages are dispatched at once. Order events render the order snapshot from the event; events that carry only a reference read the order through F18 `order.get` in-process (port `OrderSource`). `order.status_url`, `payment_url`, `invoice_url` and `bank_transfer` are null until F15/F18 offer them, so the seeded button is omitted.
- Trigger rules: `account.welcome` only for `customer.created` with `source` `storefront_signup` or `social` (not guest profiles); `account.email_change_requested` goes to the new address, `account.email_changed` to the previous one; fulfillment and refund notifications are skipped when the event's `notify_customer` is false; `order.payment_received` only when `paid_at` is more than 60 s after `placed_at`; `order.bank_transfer_instructions` only when the event says `payment_method_type = bank_transfer`.
- Staff (BR-F19-102): recipients are the F05 resolution (`resolveRecipients`, so preferences, mutes and channel restrictions apply, AC-F19-61), narrowed to `staff_recipients.user_ids/role_ids` when set, plus `staff_recipients.emails` and `slack_channel`. Email goes through `enqueueMessage` (audience `staff`); in-app and Slack go to the `StaffInbox` port, which drops them until F25 offers the inbox and Slack delivery. Members come from the `StaffMemberDirectory` stand-in (`DbStaffMemberDirectory`: organization members, role assignments through `computeGrant`, `staff_notification_preference` rows) until F02/F05 offer a lookup.
- Ports delivered: F19.8 `ConsentNotifications` (`NotificationConsentSender`) and F19.7 `SenderAlertSink` (`NotificationSenderAlerts`) are bound by `AutomationsModule` unless a test passes its own.
- Not built yet, so these notifications have no trigger yet: `order.created` (F18 checkout completion), returns, invoices, disputes, reviews, loyalty, referral, digital downloads, payment links, edits, out-for-delivery, magic link/OTP, erasure and export events. Gift card notifications have no event trigger at all (`gift_card.issued` carries no code); F13 is to call `dispatchNotification` in-process.
- `notification.send_manual` needs `messages:configure` (the `orders:write` alternative for order keys is **not yet**); `notification_setting.list` needs `messages:read`, which the nav node `notifications` now uses (F25 §9 updated).
- Admin: Settings › Notifications (`/settings/notifications`, `apps/admin/src/features/notification-settings`): grouped table with a switch per channel (a tooltip marks channels without an active provider), template link, status, per-sales-channel override count, the BR-F19-103 confirmation and the missing-email-provider warning; the drawer edits enabled, delay, minimum order total, BCC (customer email), extra staff recipients, attach invoice, reset to default and "Send again" for an order or customer id. Choosing another template or sender, staff user/role pickers, the sales-channel switcher and "Send test with a recent order" are **not yet** in the drawer (the API accepts them).
- **Not yet:** `notification.dispatch` as a registry operation (callers use `dispatchNotification` in-process), `attach_invoice_pdf` (stored, no attachment until F18 invoices), push/WhatsApp/Viber delivery (F19.23), setting `superseded_by_journey_id` when a recipe is activated (BR-F19-104, F19.14 recipes), the setup-guide step (F25) and the dashboard-wide provider warning outside the settings screen.

**F19.13 (automations: model, validator, publish), part 1**

- Tables `journey`, `journey_version`, `journey_enrollment`, `journey_step_execution`, `journey_node_stat`, `scheduled_wakeup` and `journey_signal` live in `packages/db/src/schema/journeys.ts`. Only the columns the campaigns MVP uses; A/B, holdout, split, wait-for-event, schedules and `migrate` add theirs.
- The graph schema and the validator (`validateJourney`, pure) are in `packages/contracts/src/journeys/`; the dashboard can call the same validator. A published version is immutable (trigger `journey_version_immutable`).
- `journey.draft_get`, `journey.validate` and `journey.stats` are `read_action` operations (`…/draft-get`, `…/validate`, `…/stats`).

**F19.14 (execution engine), part 1**

- The engine is in `apps/api/src/journeys`: `interpreter.ts` (pure `decide`), `runtime.ts` (business state, shared), `steps/`, `executor.ts` (the port), `engine/postgres` and `engine/memory-executor.ts`. `test/journey-executor.contract.test.ts` runs one contract against both engines and checks the import boundary (AC-F19-100).
- Each enrollment records its engine (`journey_enrollment.engine`, EP-6). Callers hold one port, `RoutingJourneyExecutor`, which passes every call to the adapter the enrollment names; an unknown name is an error. New enrollments get `JourneysModuleOptions.defaultEngine` (`postgres`), and more engines are registered with `engines`. The tick job drives the Postgres engine only; another engine runs itself.
- There are no lease columns: a timer is taken with `for update skip locked` and its step runs in that transaction. A crash rolls back the whole turn, so a step is either done and recorded or not started. `journey_step_execution` is not partitioned yet.
- Events reach the engine as §16.1 F19.12 does it: the worker consumer `journeys` stores them in `journey_signal` (once per event id); job `automations.journey_tick` (every 5 s, processed by the API, which holds the operations the steps call) routes the signals first and then runs the due timers.
- Exit conditions, goals and entries compare the event's `customer_id`; a guest's event is resolved to a guest profile by email.
- **Not yet:** holdout, wait-for-event, A/B, split, schedules, frequency of one automation per order, `migrate`, simulation. The `segment_entered` trigger, entry filters and check steps reach audiences (F19.5) through the ports `AudienceEntrySource` and `ConditionEvaluator`, bound by `journeys/audiences.ts`; `startingAudienceIds()` tells the daily comparison which audiences live automations start from.

**F19.15 (steps), part 1**

- `send_email` queues one message per step execution (idempotency key = step key). A dispatch guard repeats the checks of BR-F19-160 and 169 when a message that waited is about to leave: the run was not taken out, the automation is not paused, the cart or order still stands, the codes it shows are still usable.
- The dispatch job now commits a message as `sending` in one transaction and calls the provider in the next, so a crash cannot send it again. A message still `sending` after 15 minutes is marked `failed` with `error_code` `send_unconfirmed` (event `message.failed`) by the same job and never resent. A later `message.delivered` or `message.bounced` report, matched by our message id, corrects it and its daily counts.
- A template reads the code issued last as `coupon` and a step's code as `coupons.<key>` (also `coupons['<key>']`). Either way the used and expired check, the guard at send time and the `voucher` on the cart link apply; with several codes the link carries the one issued last among those shown. The enrollment remembers it (`context.last_coupon`). Without a code `coupon` is absent, and the template decides (the discount block aborts, so the email is dropped `aborted_by_template`).
- `issue_coupon` calls `voucher.issue_personal_code` with the customer **and their email**, so that a shopper who types that email on another device can use the code (AC-F19-97). `min_days_between_codes` counts earlier successful code steps of the customer in the same automation.
- Cart link: F15 `checkout.recover` takes `voucher_code` (F15 §8.11).
- Events name their subject by UUID; the engine turns the id of a checkout, order or customer into the public id when it reads an event, so `trigger.subject.id` and the data of the event agree.
- AC-F19-97 from the email to the order and its revenue is tested in `apps/api/test/journey-cart-to-order.test.ts`.

**F19.34 (plain-language layer), as built**

- The phrase catalog is `packages/contracts/src/campaigns/phrases.ts` over the grammar of `definition.ts`; the other shared texts (drop reasons, validator codes, *Starts when*, step and setting names) are `campaigns/texts.ts`. Contract tests: `packages/contracts/test/campaign-phrases.test.ts`.
- The `campaigns` message namespace carries its banned-word list (`packages/messages/src/namespaces.ts`); `pnpm messages:check` fails with `BANNED_WORD` (F26 §8.8 rule 8). Keys under `campaigns.dev.` are technical details and exempt.
- *Show technical details* is the user preference `campaigns.technical_details`.
- The *Campaigns* shell is `/campaigns` with the tabs *Automations*, *One-time emails* and *Audiences*; the *Segments* navigation item is now *Audiences* and `/segments` redirects to the tab.
- The messaging settings and template screens moved to `campaigns.messaging.*` and `campaigns.templates.*`. Without technical details the template screens hide the webhook tab, template keys and the code of an email.
- **Not yet:** the F26 glossary terms of §8.20.3 (F26 has no glossary yet); the native review of the translations (§17 question 21).

**F19.35 (ready for marketing), as built**

- `customer.register` and `checkout.email_update` take `accepts_marketing` and `marketing_consent_text` (the sentence the shopper saw). Both go through `MarketingOptIn.capture` (`apps/api/src/automations/marketing-opt-in.ts`); an unticked box changes nothing (03 C-28).
- The hosted preference page lists the topics per channel with *Subscribe* / *Unsubscribe* buttons and applies one change per post.
- A changed address puts `subscribed` and `pending` consent back to `not_set` (BR-F19-75); `unsubscribed` stays.
- Erasure (AC-F19-08) runs on `customer.deleted` with `data.erased = true`. **F14 has no erasure job yet, so nothing sends that flag today.**
- New environments start with the limit of 4 marketing emails in 7 days (on) and quiet hours 21:00–08:00 (BR-F19-163, 164). Environments that already had settings keep what they had.
- Screens: *Sent messages* (`/messages`), *Email delivery* (`/deliverability`) and the *Limits* tab of Settings › Messaging (email limits and email quiet hours). Codes, link addresses and references show only with *Show technical details*.
- **Not yet:** logo and accent colour inputs for the preference page (the settings fields exist); the approvals queue of §12.18; SMS and push limits on screen.

**F19.5 part 1 (audiences), as built**

- Audiences are dynamic only and compiled on demand: `segment` keeps the definition and the last counts; there is no `status`, compiled form or incremental update yet.
- Conditions are asked of their owners (03 C-28). Geography `default_shipping` uses the default shipping address, else the billing one; `postal_code` `in` matches a prefix; `customer_group` accepts dynamic groups; `aov` ignores the currency; `context` conditions are refused (check steps only).
- *Can receive email* means a `subscribed` channel-level consent and an address that is not suppressed.
- `segment.entered` / `segment.exited` come from a daily comparison, only for audiences a live automation starts from. The first comparison, one after a changed definition, and one with a baseline older than 3 days announce nothing (this replaces the diffs of BR-F19-27 for the MVP).
- The builder offers the phrases of §8.20 with one level of *all* / *any*. A rule that matches no phrase shows as *A custom rule*, is kept unchanged on save, and shows its JSON only with *Show technical details* (AC-F19-90).
- Not built yet: static audiences, CSV, snapshots, export, description editing.

**F19.10 part 1 (email editor), as built**

- An email message can use `editor: visual`: `body` is `{type: 'visual', blocks[]}` with the eight blocks of §1.4 (`packages/contracts/src/campaigns/email-blocks.ts`). The server compiles them to HTML with Liquid at lint, preview and send time; nothing compiled is stored. Layouts do not apply. MJML, sections, themes and the other blocks of §8.12.2 are not built.
- Personal details are first name, last name and shop name. The two customer details need a fallback (AC-F19-88).
- The discount block reads `coupon` (the last code issued) or `coupons.<step_key>`, and aborts the email when there is no code (BR-F19-169). With such a block every *cart* button carries `voucher=<code>` (BR-F19-170). Code-editor templates get neither automatically.
- Product and picture blocks keep the name, picture URL (`email_600` preset) and link chosen at edit time. No price is shown, so none can go stale.
- A marketing email keeps its footer; without one the ordinary unsubscribe and address lint blocks publishing.
- The preview shows the saved draft, at computer or phone width. Sample data includes the code `SAMPLE10`.

**F19.18 part 1 (step editor), as built**

- The *Automations* tab is the F25 list page inside the *Campaigns* header: search, status filter, sorting by name and creation time, a total and pages. `journey.list` takes `filter` on `status` (`eq`, `in`) and answers `total_count` when asked; archived automations show only when a status filter asks for them. With `messages:read` the list also shows orders and revenue (after refunds, per currency) from `journey.results_list`, each a link to the results, and the rule for counting them below the table. `journey.list` and `journey.get` carry `recipe_key`, `recipe_detached`, `starts_when` and `in_progress`.
- The editor is `/campaigns/automations/$journeyId`: the canvas of §12.0.3, built on React Flow (`@xyflow/react`) with elkjs for the automatic layout. Every automation opens on it, ready-made ones included. It has the dot grid, the inverse *Starts when* card, labelled branch outputs, pan, zoom (buttons, fit, ⌘/Ctrl + scroll), minimap, *Tidy up*, undo and redo (buttons and keyboard), and the main sidebar as the icon rail while it is open.
- Steps are added from the searchable list on the left (drag onto the canvas, onto a line to insert there, or click to add after the selected step) and with "+" on lines and open ends. Cards are dragged freely; a path is drawn from an output dot to a card, or chosen in the panel under *Then*. *Delete* rejoins the path; where a branching step leaves that open, what only it led to is removed too and the screen offers *Undo*.
- The right panel is always there: the summary of the automation, the form of the selected step, or the short setup. Below 900 px the list hides and the panel stacks below the canvas.
- Card positions are `journey.layout`, not part of the version: moving cards publishes nothing, detaches no ready-made setup and needs no publish permission.
- A check uses the phrases marked `check`; a rule that no phrase matches is shown as a custom rule and saved unchanged.
- The problems list is `journey.validate` in the texts of §8.20.5. Why an email was not sent is shown per customer in the texts of §8.20.4. *Send test* is `template.test_send`.
- Sending hours are the environment's quiet hours and are read only here.
- Screen texts are in the `campaigns` namespace; the page loads it with `useNamespaces`.
- **Not yet:** a left-to-right layout, renaming on the canvas, version history and diff, statistics on the canvas, simulation (F19.17), editing sending hours from the editor. Undo lives as long as the page is open.

**F19.21 part 1 (ready-made automations), as built**

- `recipe.list` answers the four recipes with their automation, stored settings and templates; `journey.create_from_recipe` writes a draft and seeds its emails in the environment's languages (`en`, `bs`, `hr`, `sr`); `journey.recipe_settings_update` recompiles the draft. Settings, graphs and the preview timeline are in `packages/contracts/src/journeys/recipes.ts`, so the form previews what the server compiles.
- Picking a ready-made automation in *New automation* opens `/campaigns/automations/setup/$recipe`: the canvas with a read-only preview, compiled in the browser, and the short setup in the right panel. The automation is created only on *Save* or *Turn on*, so looking and leaving leaves no draft. After that the same setup sits in the right panel of the editor and the canvas follows it as it is edited. The first change of the steps by hand asks before it detaches.
- A recipe has one automation that is not stopped or archived. Editing its steps on the canvas detaches it (BR-F19-67): the setup form is then locked. Changing the setup keeps emails already edited.
- Turning on is `journey.publish` after saving the setup; there is no `recipe.activate` and no `journey.recipe_detach` operation. Turning on *Abandoned cart* sets the abandonment threshold of every channel to the first wait (BR-F19-171), when the person may change checkout settings.
- Without a sending channel or a marketing topic the setup answers `RECIPE_REQUIREMENT_MISSING` and the form says which is missing.
- The hosted checkout's cart link passes `voucher` to `checkout.recover`, so the code is applied without typing. `apps/storefront` has no cart link route yet.
- **Not yet:** email subjects and texts as setup form fields (they are edited in the email editor), settings and recipes of part 2 (§8.15).

**F19.19 part 1 (one-time emails), as built**

- Tables `broadcast` and `broadcast_recipient` (migration 0106); module `apps/api/src/broadcasts`. Events `broadcast.status_changed`, `broadcast.started`, `broadcast.completed`.
- The audience is taken once, when sending starts (job `automations.broadcast_tick`), and queued into the F19.11 pipeline in batches. A batch is queued in one transaction with its recipients marked while the email's row is locked, and the message's idempotency key is `bct:{broadcast}:{customer}:1`, so a crash or a second worker sends nothing twice. The next batch waits until the pipeline has handed out the previous one.
- Consent, suppression, limits and sending hours are decided by the dispatcher for each customer at send time. The *Check and send* numbers are the same checks asked in bulk at that moment.
- Pause holds what has not been sent (the dispatcher leaves those messages alone); cancel drops it with `broadcast_cancelled`. An audience used by a scheduled email cannot be deleted; a running email already has its list of customers, and a draft that lost its audience cannot be sent.
- The email must be a published marketing email that needs nothing but the customer and the shop: no cart, order or discount-code blocks.
- **Deviation:** the default sender and the *promotions* type of email are used; the flow offers no choice of either, and no preview of the email.
- **Also changed:** the F24 integration service locks a connection `FOR NO KEY UPDATE` instead of `FOR UPDATE`; two send workers deadlocked on it.

**F19.20 part 1 (results), as built**

- Tables `conversion_attribution` and `attribution_signal`. The worker consumer `attribution` stores order events; the API job `automations.attribution_tick` reads the order through F18 `order.get` and counts it for at most one email (the last one clicked in the window). Cancellations and refunds correct the row from the order's current state.
- Orders of a guest are matched to emails by the hash of the order's email address, besides the customer id.
- `attribution_open_window_hours` defaults to 0; existing settings at 24 were set to 0.
- Amounts are added per currency only.
- `broadcast.stats` (`GET /broadcast/{id}/stats`) and `journey.results` (`GET /journey/{id}/results`: `total` and `steps[]` by `node_id`) answer the same counts: `recipients, waiting, sent, delivered, opened, clicked, unsubscribed, failed, skipped, skipped_by_reason[{reason, count}], orders, revenue[{currency, gross, net}]`, plus `attribution {click_window_hours, open_window_hours}`.
- **For lists of automations:** `journey.results_list` (`POST /journey/results-list`, `{journey_ids: 1…100}`, permissions `automations:read` and `messages:read`) answers `{attribution, items: [{journey_id, …the counts above}]}`. An automation without emails yet has zeros; an unknown id is left out.
- Screens: results on the page of a one-time email, and `campaigns/automations/{journeyId}/results` for an automation and its steps (steps come in the order of the newest version, numbered and with the name of their email (`email_name`), and those no longer in it last; the node id shows with `campaigns.technical_details`).

**Not yet** (F19.19, F19.20): time-zone send mode, throttling, A/B test, follow-ups, test send and duplicate from the flow, choosing sender and type of email; goal and last-open models beyond the settings, holdout lift, `analytics.*` operations and dashboards, the F22 feed and F25 home widgets. The one-time emails tab and the results screen ask for the `campaigns` texts (F26.3 `useNamespaces`); the other campaign screens and the rest of the dashboard do not ask for theirs yet, so they stay in English until their tabs or routes are opened after one of these two.

---

## 17. Open questions

1. **NEW tables to add to the registry** (F19-owned): `automation_settings`, `customer_profile`, `push_device` (`pdv`), `event_definition` (`evd`), `journey_node_stat`, `messaging_consent_event`, `message_daily_stat`, `subscription_topic_translation`. Approve names/prefixes.
2. **Guest profiles for every captured email** — F19 relies on F14 creating a `customer` (guest profile) for newsletter-only subscribers and gift card recipients. F14 must confirm this model (vs. a separate "contact" entity), and how guest profiles convert on registration.
3. **Attribution revenue basis**: order gross total (current default) vs. merchandise subtotal after discounts excl. shipping/tax (aligns with F20 loyalty basis). Which should dashboards show by default? **Resolved: 03 R-08** (order total gross); opens do not count by default (R-31).
4. **Default holdout** for recipes: 0 % (merchant gets full revenue) vs. 5 % (honest lift measurement). Recommendation: 0 % default with a prominent "Measure lift" toggle. **Resolved: 03 R-09.**
5. **Visitor-level segments** (anonymous audiences for on-site messages) are out of scope v1 — confirm.
6. **WhatsApp** as v1 or v1.1 (requires Meta business verification and template approval sync)?
7. **Back-in-stock and review request** default ownership: keep both transactional notification and recipe (current spec, recipe supersedes) or recipe only?
8. **{Brand} Email Messenger shared sender** (`platform_email`, an installable extension, not built in) limits and whether marketing is allowed before domain verification (spec: not allowed).
9. **SMS short links domain** — platform-owned short domain per region vs. merchant domain only.
10. **F13 contract**: `voucher_code.issue` with `starts_at`, value/min-spend overrides, template vouchers (`is_template`) and recovery URL `voucher=` auto-apply need F13/F15 confirmation. **Resolved for the MVP (03 C-06):** `voucher.issue_personal_code` is used; overrides and `starts_at` stay open.
11. **F15 contract**: `checkout.abandoned.furthest_step`, `payment_failed` flag, `checkout.list_active_containing_variant`, `checkout.create_from_order` (reorder) need F15 confirmation. **Partly open:** the built event has no `furthest_step` or `payment_failed`; R2 waits for them (§8.15.0).
12. **Retention plan tiers**: 13 months raw events default; Scale plan 25 months? (F03).
13. **Ad audience sync** (Meta Custom Audiences / Google Customer Match) as F24 connectors consuming segment membership — v1.1?
14. **Staff weekly digest** content depends on F22 rollups; if F22 is late, ship digest with F19/F18-only metrics.
15. **Auto-capture defaults**: `product_viewed` defaults to `client` because product pages are usually cached. Should storefronts that render uncached be able to switch it to `server` per channel, or is the environment-wide setting enough?
16. **SDK scope at launch**: plain JS + React + Next.js only, or also Vue/Nuxt and SvelteKit? Native iOS/Android SDKs stay out of v1 (§1.3).
17. **Campaign approvals** (plan reviewed before items go live): not in v1.
18. **Ad-spend import** (Google Ads, Meta) to fill campaign budget/actual spend: F24 connector capability in v1.1?
19. **"Launch now"** that moves every linked item's start to now, with per-item confirmation: later.
20. **Cart reminders without marketing consent** in Bosnia and Herzegovina: allowed or not? Legal review 90 §K8. Until then only people who agreed receive them.
21. **Native review** of the `bs`, `hr` and `sr` phrases and word list (§8.20.3, §12.0.1) before release.
22. **Dashboard in `bs`, `hr`, `sr`:** **Resolved 2026-12-22:** F26 §5.1 now lists all three (Serbian in Latin script). They become selectable with F26.5 once their texts pass the F26 §6.6 gates.
