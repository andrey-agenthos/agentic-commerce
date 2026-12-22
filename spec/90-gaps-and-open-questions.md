# 90 — Gaps, Decisions Taken, and Open Questions

This file lists (A) things you did not mention that I consider **critical** and have already put into the spec, (B) important capabilities I deliberately left **out of v1** (please confirm), (C) **decisions taken on your behalf** that change the shape of the system, and (D) **open questions** that need your answer. Per-module open questions are at the end of each `features/Fxx` doc; only the cross-cutting ones are here.

---

## A. Critical items you didn't mention — already included

| # | Item | Why it matters | Where |
|---|---|---|---|
| A1 | **Environments** (production / staging / development / sandbox) per store, with clone and "promote configuration" | Merchants must test automations, payment and shipping integrations without touching live data. Saleor Cloud's core concept. | F02 |
| A2 | **Taxes** (EU VAT incl. OSS & B2B reverse charge with VIES, US sales tax via tax apps, net vs gross pricing per channel) | You can't sell legally without it; it changes the price pipeline. | F12, 01 §6 |
| A3 | **EU Omnibus price history** ("lowest price in the last 30 days" shown next to discounts) | Legal requirement in the EU for any strike-through price. | F07, F13 |
| A4 | **Returns / RMA + refunds + exchanges + store credit**, customer-initiated via storefront API | EU 14-day withdrawal right; big support cost driver. | F18, F13 |
| A5 | **Inventory ledger, reservations & allocations**, preorders/backorders, transfers, stock-takes | Overselling prevention; required for bundles and click & collect. | F10 |
| A6 | **Customer data, consent & GDPR** (marketing consent per channel/topic, double opt-in proof, export, erasure with financial-record retention) | Automation is illegal in the EU without provable consent. | F14, F19 |
| A7 | **Transactional notifications** (order confirmation, shipping, refunds, password reset …) — Saleor ships none; apps must send them | Every store needs them on day one. | F19 |
| A8 | **Reviews & ratings** | Feeds SEO (AggregateRating), automations (review requests), loyalty (points for reviews). | F14 |
| A9 | **Price lists & tiered/volume pricing, customer groups** (B2B/VIP) | Saleor's biggest commerce gap; needed for wholesale channels. | F12, F14 |
| A10 | **Search & faceted navigation, merchandising rules, redirects & sitemaps** | Headless storefronts need these from the platform. | F22, F21 |
| A11 | **Analytics & reporting** incl. VAT/OSS report, attributed revenue for recommendations and automations | You need to prove automation & cross-sell ROI. | F22 |
| A12 | **Import / export / bulk ops + migration importers** (Shopify, WooCommerce, Magento, Saleor) | Onboarding existing merchants. | F23 |
| A13 | **Audit log** across all entities (+ SIEM streaming) | Enterprise requirement; Saleor has only per-entity events. | F02 |
| A14 | **Platform billing & quota enforcement** | You mentioned billing settings; the metering design affects every module. | F03 |
| A15 | **OAuth 2.1 for MCP clients**, per-session permission narrowing, dry-run & confirmation for destructive tools | MCP "enabled by default" is only safe with this. | F04 |
| A16 | **Polish market connectors**: PayU, Przelewy24, BLIK, InPost lockers, DPD, DHL, GLS, Poczta Polska, Allegro, Fakturownia/inFakt | Your example channel was PLN. **2026-12-03: first merchant is in BiH, so these move from P0 to P1** and BiH connectors take their place (§K). | F24, F17 |
| A17 | **Brands** as first-class entities | Needed for filters, SEO pages, promotions, feeds. | F08 |
| A18 | **Content models / pages / menus** (Saleor "Models" & "Structures") | Headless storefronts need CMS-lite for size guides, blog, landing pages. | F21 |
| A19 | **Multi-language platform UI as core** (your request): message catalogs for both dashboards, staff emails, errors and labels; separate UI language / formatting / content locales; Polish plural forms; RTL-ready layouts; org terminology overrides; localized storefront error messages; translation management with release gates | Retrofitting i18n later means touching every screen; it must be a rule from the first slice. | **F26**, 01 §17, 03 S-11 |

## B. Deliberately out of scope for v1 (please confirm or promote)

| # | Capability | Recommendation |
|---|---|---|
| B1 | **Subscriptions / recurring orders** (replenishment subscriptions, subscribe & save) | **Strongly consider for v1.1.** Building blocks are in place (saved payment methods F16, replenishment reminders F19). Needs a new module F28. |
| B2 | **Line-item personalization / product options** (engraving, monogram, *made-to-measure suit measurements*, gift messages per item) | **Probably needed for a suit/tie catalog.** Today modelled via `checkout_line.metadata`; a typed "line options" feature (option sets with price surcharges, validation, shown on order lines & packing slips) would be a new module F29. |
| B3 | **B2B companies** (business units, buyer roles, approval flows, quotes, net-30 payment terms, PO numbers beyond a free-text field) | v2. v1 covers customer groups + price lists + VAT ID + tax exemption. |
| B4 | **Hosted checkout & hosted customer account pages** | **Decided 2026-12-03: we offer hosted checkout → spec [F30](features/F30-hosted-checkout.md), v1.1 (track T6-D), 03 C-26 / R-28.** Optional alongside the headless Checkout API, built by us on the public Storefront API only (C11), served on the merchant's `checkout` domain (F02) with the platform host as fallback. Defaults confirmed: merchant-configurable return (our order page or a redirect), guest checkout plus optional sign-in, simple branding (no CSS or scripts). **Hosted customer account pages are not included** (F30 §17 Q1). |
| B5 | **Reference storefront / starter kit** (e.g. Next.js) | Not a platform feature, but adoption depends on it. Recommend building it in parallel as the first API consumer. It should use the storefront analytics SDK (F19 §9.15) and pass every tracking-health check, so merchants who start from it get complete analytics on day one. It must also render every page template through F27 `<LayoutZone>` from its first page (03 R-26). |
| B6 | **POS / in-store selling** | Channel "POS" is supported as a concept; no POS app in v1. |
| B7 | **Multi-vendor marketplace** (sellers, commissions, payouts) | Out of scope. |
| B8 | **Fractional quantities** (sold by weight/length, e.g. fabric by the metre) | Out of v1 (quantities are integers, 01 §5). |
| B9 | **Duties & landed cost** for cross-border | Via tax/duty apps later. |
| B10 | **Polish KSeF e-invoicing** (mandatory national e-invoice system in Poland during 2026) | Not in the platform core. **If your first merchants are Polish VAT payers, this is a must-have connector** (F24 invoicing category, via Fakturownia/inFakt or a direct KSeF connector). **2026-12-03: not needed for the first merchant (BiH, §K); stays a connector for Polish merchants later.** BiH needs fiscalization instead (B13). |
| B11 | **Gift registry, product Q&A, UGC galleries** | Later. |
| B12 | **Full PSP payout reconciliation** | Basic in F16; full accounting reconciliation later. |
| B13 | **Bosnia and Herzegovina fiscalization** (fiscal receipts for B2C sales, reported to the tax authority) | **Must-have before the first merchant goes live** (§K, K4). Not in the platform core: one F24 `fiscalization` connector `fiscal_ba` with a regime per connection (`srpska`, `fbih`, `brcko`), triggered by F18 order payment and refunds, storing the receipt's verification data on the order. **Republika Srpska regime first** (first merchant, §K5); FBiH and Brčko after. Needs its own design pass (F18 contract) once Republika Srpska's rules for online card and COD sales are confirmed. |

## C. Decisions taken on your behalf

| # | Decision | Alternative rejected | Reversible? |
|---|---|---|---|
| C1 | Hierarchy **Organization → Store → Environment**; all commerce data isolated per environment (`environment_id`) | Saleor's Project → Environment; or a Stripe-style live/test flag | ✅ **Confirmed by you (2026-12-02):** each store has multiple environments, matching Saleor Cloud (Project → Environments) |
| C2 | **One currency per channel**; other currencies = other channels; optional price derivation rules with FX + rounding | Shopify-Markets-style automatic FX on one channel | Medium |
| C3 | **Every product has ≥ 1 variant**; price lives only on `variant_channel_listing` | Price on product for simple products | No (core invariant) |
| C4 | Products have **one primary category + any number of secondary categories** | Single category (Saleor) | Easy |
| C5 | Attributes are typed (14+ input types), assigned per product type at **product level** and **variant level**; variants never have variants; ≤ 5 variant-selection axes | Free-form metafields | No |
| C6 | **Money as decimal(19,4) + currency**, half-up rounding at line level, order discounts allocated to lines | Integer minor units | Hard later |
| C7 | **Gift cards & store credit are tenders** (don't reduce tax base); **loyalty redemptions are discounts** (do reduce it) | Loyalty as tender | Medium |
| C8 | **Transactions-based payments** (authorize/charge/refund/cancel events per transaction, many transactions per order) like Saleor | Single "payment" per order | No |
| C9 | **Bundle offers** ("suit + tie ⇒ 5 %") are **promotions** (F13 `type = bundle`); **fixed bundles** are products of kind `bundle` with components (F11) | One bundle concept for both | Medium |
| C10 | Automation is **built in** (journeys, segments, messaging) rather than an integration with customer.io/Klaviyo; external ESPs are only delivery providers | Pure integration | Medium — we still emit all events via webhooks so merchants *can* use Klaviyo instead |
| C11 | Every Admin API operation is automatically an **MCP tool**; dashboard has no private endpoints | Curated MCP tools only | Easy to narrow |
| C12 | Shopper accounts (F14 `customer`) are **separate from platform users** (F01 `user_account`), per environment | Shared identity | No |
| C13 | **No Free plan** (2026-12-03): every plan is paid, with a cheap entry plan. every new organization gets a **14-day trial** of the plan it picks (default Starter), no payment method needed, test-mode payments only until one is added; when a trial ends unconverted or a plan is cancelled, the org becomes read-only and data is kept 30 days (placeholder), then deleted (F03 BR-F03-06, -24). Applied in F03, F02, F04 | Free developer tier | Medium |
| C14 | **Monri is the MVP payment provider** (user decision 2026-12-03). F16.4 builds the connector framework with Monri (WebPay Components, Redirect fallback; F24 §9.9.1); **Stripe moves after MVP** (first connector in M5 T5-D, with PayU and Przelewy24). Monri's API reference is not public: the developer pack (API spec, callback signing, test environment, test cards, currencies, partial capture/refund rules) must be requested from Monri before F16.4/F24.11 start | Stripe as the first connector | Medium (connectors share one contract; order can change) |

## D. Open cross-cutting questions for you

1. ~~Target market & first merchants~~ — **decided 2026-12-03: the first merchant is in Bosnia and Herzegovina** (channel `BA – BAM`, outside the EU). Consequences and follow-ups in §K. The merchant is registered in **Republika Srpska** (2026-12-03, §K5). Monri must work for merchants in any part of BiH (§K10). Still open: the merchant's vertical (fashion/suits would make B2 line-item options relevant).
2. ~~Environments (C1)~~ — confirmed: Organization → Store → multiple Environments.
3. **Subscriptions** (B1) and **line-item personalization** (B2): v1 or later?
4. ~~Hosted checkout (B4)~~ — decided 2026-12-03: we offer it, optional next to the headless Checkout API. Specified in F30 (v1.1). Still open there: hosted account pages, whether it is included in every plan, a drop-in cart widget (F30 §17).
5. ~~Automation scope (C10)~~ — decided 2026-12-03: **no base plan includes emails or SMS.** Sending goes through delivery-provider extensions. Merchants either connect their own provider (SES/Postmark/SMTP/Twilio …, never charged by us) or install our own **"{Brand} Email Messenger"** / **"{Brand} SMS Messenger"** from the Extensions hub, which sit in the same catalog as the other providers and are paid per email / per SMS segment from the first message. Each plugs into the F19.7 provider adapter contract; usage is metered through F03 (`emails`, `sms_segments`, managed sends only). Prices are placeholders (email provider expected to be Resend) and set by platform admins in the plan catalog without a release (F03 §6.1.2). **Same flow for email and SMS, no built-in sender:** a merchant who adds an SMS or email step to a campaign without a provider cannot publish; the editor sends them to a chooser of delivery extensions where our Messenger is one of many (F19 BR-F19-156). Transactional emails (order confirmation) also need an email provider, so the setup guide lists it. Open: (a) real prices and volume tiers; (b) sender-domain verification, shared vs dedicated IP and abuse policy for our email sender; (c) which SMS provider backs our SMS and its country coverage. Delivery: the two adapters are added to F19.7 / the F24 catalog (not yet sliced).
6. **Pricing model of the platform** (F03): GMV-based (like Saleor Cloud), order-based, or seat-based?
7. **Data residency**: which regions at launch (EU only? EU + US)?
8. **Dashboard languages at launch** (F26 OQ-F26-01): *with a BiH first merchant (§K), the three official languages of BiH — Bosnian, Croatian and Serbian (Latin, and Cyrillic as used in Republika Srpska) — matter more than Polish.* Current proposal: Polish + English GA, German/French/Spanish/Italian/Dutch/Portuguese (BR)/Japanese beta — or a different set? Czech/Ukrainian dashboards? **Decided 2026-12-22:** Bosnian, Croatian and Serbian (Latin) join English, Polish and German as GA at launch; the beta set stays. Serbian in Cyrillic is open (F26 OQ-F26-07).
9. **AI features**: the spec includes AI-assisted complementary-product suggestions (F11), alt-text and description generation (F07/F09), and an in-dashboard assistant on top of MCP (F25). Which model provider/budget constraints apply?

## E. Decisions taken during spec review

The writers raised about 60 open questions. Those that only needed a consistent cross-module answer were decided in `03-cross-module-contracts.md` §3 (R-01 … R-21). Highlights you may want to overrule:

- **R-02 MCP surface:** MCP sessions see a curated "essentials" toolset plus generic `operation_search` / `operation_describe` / `operation_execute` tools that reach every Admin operation, instead of ~600 tools listed at once. Toolset `all` lists everything.
- **R-07 One profile per email:** every captured email (newsletter, back-in-stock, gift-card recipient) becomes a guest `customer` profile.
- **R-08 Attribution:** automation revenue is reported on order gross total by default.
- **R-10 Shipping zones:** may overlap only at different specificity; the more specific zone wins.
- **R-22 / C-20 Customer types:** customers get Saleor-style *types* with typed attributes from the same attribute system as products (e.g. a *Made-to-measure* type with chest/waist/inseam). Automation traits (F19) stay separate.
- **C-21 Store dashboard parity:** a top-level **Extensions** section merges apps and integrations (Installed / Explore / Add extension). The sidebar footer gets Search, Playground (⌘') and What's new. Configuration is regrouped like Saleor's and now includes *Snapshots & data*, *Staff members* and *Roles & permissions*; these are still org-level objects, shown scoped to the store.
- **C-01 Bundles:** bundle price is set on the bundle, allocated to its components for tax/refunds; returning one item of a "suit + tie −5 %" offer does not claw back the discount on the kept item.

## F. Further open questions raised by the module docs (need your input)

| # | Question | Raised in |
|---|---|---|
| F1 | ~~Free plan~~ — decided: no Free plan (C13). Trial: 14 days. Open: price of the entry plan, whether to keep the 30-day read-only retention, and whether a permanent test-mode sandbox is wanted later | F03 |
| F2 | Where does the billing control plane live (single EU deployment vs per region), and which legal entity sells the platform? | F03 |
| F3 | Should EU Omnibus "prior price" also apply to consumer-facing price lists (needs an audience dimension in price history)? | F05/F12 |
| F4 | Product Q&A on product pages: v1 or later? (F14 defaults to later.) | F14 |
| F5 | Local delivery time slots (e.g. same-day courier windows): v1 or later? | F17 |
| F6 | AI features: which model provider, and should AI usage (descriptions, alt text, relation suggestions, assistant) be metered per plan? | F03/F09/F11/F25 |

## G. Settings walkthrough review (2026-12-02 screen recording)

Every settings screen in the recording was checked against the spec. **Already covered:** company info and legal data (F05), customer accounts with email confirmation and guest-order claim (F14), gift-card expiry (F13), staff and customer emails: per-channel sender, branding, layouts, per-event toggles, translations, suppression, test send (F19 + F05 branding/url_templates), extensions hub (F25/F04), snapshots (F02), taxes by channel/country/class (F12), product types incl. gift-card kind (F06), attributes (F06), shipping zones (F17), warehouses incl. pickup (F10), orders & fulfillment (F18), customer types (F14), permission groups with channel restriction (F02 `role_assignment.channel_ids`), unsaved-changes guard (F25 BR-F25-51).

Small gaps closed in this pass:

| Item | Priority | Where |
|---|---|---|
| Gift-card expiry in days / weeks / months / years (was months only) | **MVP** | F13 `gift_card_expiry_period_value/unit`; built in slices F13.13 / F13.19 |
| "No shipping zone" warning on warehouses that can't ship | **MVP** | F10 BR-F10-07a, §12.1; built in slice F10.2 |
| Per-channel "always send in language X" for customer emails | Later (v1.1) | F19 `channel_locale_policy`, BR-F19-82, §12.14; slice F19.25 |
| Merchant custom template variables `{{ vars.* }}` | Later (v1.1) | F19 `template_variables`, §12.14; slice F19.25 |
| Storefront-layout preview on the product type (Product details / Shopper picks / Variant facts) | Later (v1.1) | F06 §12.6; slice F06.14 |
| Attribute list filter by product type | Later (v1.1) | F06 §12.1; slice F06.14 |
| Store role templates (Fulfillment, Content editor, Discounts, Translator …) | Later (v1.1) | F02 §11.3; slice F02.22 |
| Staff/platform emails through the merchant's own SMTP / sender domain | Later (Enterprise) | not specified; platform sends staff emails today |

Delivery: v1.1 track T6-A in `91-delivery-plan.md`.

## H. Analytics & behaviour tracking review (2026-12-02)

Question: can merchants see what shoppers do on the storefront and get full insight into customer habits? **Already covered:** browser/server event ingestion with consent, bot filtering and identity linking (F19), sessions and a 7-step funnel, ~60 metrics and ~45 standard reports, cohorts and LTV, search analytics, report builder, MCP query tool, GA4/Meta/TikTok server-side forwarding (F22).

The weak point was **data collection**: in a headless platform the merchant's developers build the storefront, so reports are empty when a storefront forgets to send events. Gaps closed in this pass (contracts 03 C-23, R-24, R-25):

| Item | Priority | Where |
|---|---|---|
| Record cart, checkout and search events from the platform's own Storefront API calls (auto-capture), so they don't depend on storefront code | **Launch** | F19 §8.2.7, BR-F19-140…143; slice F19.26 |
| Browser and OS family on every event (raw user agent still discarded) | **Launch** | F19 BR-F19-144; slice F19.26 |
| Tracking health: checks and screen showing whether each storefront sends enough good data, with alerts | **Launch** | F19 §8.2.8, `tracking_daily_stat`; slice F19.27 |
| Storefront analytics SDK (JS core, React, Next.js) with consent-manager adapters (Google Consent Mode v2, IAB TCF, Cookiebot, OneTrust, Usercentrics) | **Launch** | F19 §9.15; slice F19.28 |
| Event analytics store in a columnar database, one row per session | **Launch** | F22 §5.2.10, §8.24, R-24; slice F22.26 |
| Traffic sources (paid search, social, email, AI assistants, marketplaces …), campaigns, landing and exit pages, pages, devices & browsers, visitors by country, new vs returning visitors, sessions explorer | **Launch** | F22 §8.25, §8.27, §12.17, §12.20; slice F22.27 |
| Customer habits: RFM groups, time between purchases, second-purchase rate, what first orders bring customers back, products bought together, what customers buy next, high-views-low-sales products | Later (v1.1) | F22 §8.28, §12.18; slice F22.29 |
| Paths through the site and paths to purchase | Later (v1.1) | F22 §8.27; slice F22.29 |
| Automatic insights: anomalies with their main drivers, "Why did this change?" on any KPI | Later (v1.1) | F22 §8.30, §12.19; slice F22.31 |
| Multi-touch marketing attribution (6 models) | Later (v1.1) | F22 §8.26; slice F22.28 |
| Warehouse export (BigQuery, Snowflake, Redshift, Databricks, Parquet files) | Later (v1.1, plan-gated) | F22 §8.29; slice F22.30 |
| Session replay and heatmaps: link to Microsoft Clarity, Hotjar, PostHog, FullStory or LogRocket instead of building them | Later (v1.1) | F22 §8.31; slice F22.32 |
| Ad-spend import and return on ad spend | Open (F22 Q16) | not specified |
| Predictive LTV and forecasting | v2 | F22 §1 out of scope |
| Native mobile SDKs (iOS/Android) | Later | F19 §1.3 |

Decisions taken on your behalf (reversible): behavioural data for reports lives in a columnar database next to Postgres (R-24); a new campaign mid-session starts a new session, as in Google Analytics (BR-F22-053); multi-touch attribution is reporting only and never changes journey revenue or money totals (R-25); cart and checkout events default to auto-capture, product and page views stay storefront-sent because those pages are usually cached (F19 BR-F19-143).

Open questions: columnar store hosting (F22 Q15), ad spend & ROAS (F22 Q16), SDK frameworks at launch (F19 Q16), session retention by plan (F22 Q18).

Delivery: launch items in M4 T4-A and M5 T5-A; v1.1 items in track T6-B (`91-delivery-plan.md`).

## I. Storefront layouts review (2026-12-02)

Question: how can merchants change parts of a custom Next.js storefront (e.g. turn a "1 large + 2 small" hero into a "3 × 2" grid, or swap a product tile for a category tile) without being able to break the design? **Answer: F27 Storefront Layouts** (03 C-24, R-26). Developers define section types, layout options, slot rules and templates in code; merchants arrange content only within those rules.

Split by "would the storefront or stored data have to change to add it later?":

| Item | When | Where |
|---|---|---|
| Definition format, push from CI, compatibility check, deprecation | **MVP** | F27.1, F27.2 |
| Layout document with stable node IDs; validation on every write path | **MVP** | F27.1, F27.3 |
| Content vs structure permission split (`layouts:write` / `layouts:structure`) | **MVP** | F27.3, F02 §11.2.3 |
| Draft/published, immutable revisions, restore, preview tokens | **MVP** | F27.4 |
| Translations (shared structure, per-locale field values) | **MVP** | F27.5 |
| Target and channel resolution order; Storefront API with expansion and cache tags | **MVP** | F27.6 |
| Next.js SDK: renderer that skips unknown types, isolates errors and annotates nodes in preview | **MVP** | F27.7 |
| Storefronts screen, form editor, reference index | Later (M4) | F27.8–F27.10 |
| Visual click-to-edit editor, scheduling, per-section audiences | Later (M5) | F27.11–F27.12 |
| Shared sections, presets, environment promotion, rename migrations | Later (v1.1) | F27.13–F27.15 |

Until the form editor ships, merchants edit layouts through MCP (e.g. in Claude) or the Admin API; first content comes from template defaults in code.

Open (F27 §17): native apps as separate storefront clients; ~~customer-group dimension in layout resolution~~ (decided 2026-12-03: not at launch; per-section audiences in F27.12 cover it later); section-level analytics; definitions editable in the dashboard (proposed: no).

## J. Marketing & campaigns review (2026-12-03)

Benchmark: Commerce Engine's *Marketing & campaigns* pages (SEO and AI discovery, coupons and promotions, event-triggered campaigns, marketing analytics) and their linked coupons, analytics and customers-and-loyalty pages.

**Already covered, usually in more depth:** offer types incl. tiered, fixed price, free gifts, BXGY, volume, free shipping (F13); first-order, segment, group and named-customer eligibility, limits, priority, combinability, drafts and schedules (F13); near-miss hints such as "add 30 PLN for free shipping" (F13); bulk influencer codes (F13); abandoned carts, order and shipment triggers, opt-ins per channel and topic (F15, F18, F19); native email/SMS/WhatsApp/Viber/push sending, journeys, recipes, broadcasts with A/B tests (F19; Commerce Engine only hands events to external tools); segments and customer groups (F19, F14); loyalty tiers, multipliers, expiry, import (F20); referrals (F20); first/last/multi-touch attribution with click IDs, sessions, funnels, AI-assistant traffic source, campaign reports, GA4/Meta/TikTok forwarding (F22); OTP sign-in (F14); Product and ProductGroup JSON-LD, sitemaps, robots, canonicals (F21).

**Gaps closed in this pass (03 C-25, R-27):**

| Gap | Decision | Where | When |
|---|---|---|---|
| No campaign umbrella over promotions, automations, broadcasts, layouts | **F19 becomes the Campaigns module**: campaign hub (campaign record, linked items, calendar, launch check, results without double counting) next to automations and broadcasts | F19 §5.33–5.34, §9.16, §12.21–12.24 | M4 (results M5) |
| Automations and broadcasts sit apart from campaigns | *Marketing › Campaigns* holds Campaigns · Automations · Broadcasts · Calendar; SEO moves from Content to Marketing | F25 nav, R-27 | with F19.30 |
| Shoppers can't see which codes are available for their cart | Public codes (`show_on_storefront`) and `checkout.available_offers` with savings or reasons | F13 | M4 (T4-C) |
| "Bonus points" coupons | Earn-rule trigger `voucher_redeemed` | F20 | M4 (T4-D) |
| No Segment/RudderStack forwarding with standard event names | Server-side CDP destinations, Segment Ecommerce Spec v2, shared event ids | F22, F24 | M5 (T5-A) |
| No live sessions/events view | Live view + admin event stream | F22 | v1.1 |
| Not discoverable by AI assistants | `llms.txt`, Markdown renditions, preview-host `noindex` | F21 | M5 (T5-C) |
| AI shopping agents in the browser | Storefront agent tools (WebMCP); never checkout or payment | F04 + storefront SDK | M5 / v1.1 |

None of these changes an MVP table or the storefront contract, so the MVP scope is unchanged. Modules were regrouped by domain (README §3.1); the campaign hub was added to F19 rather than a new module, so automations and campaigns are one module.

Open: campaign approvals; ad-spend import from Google/Meta (F24, v1.1?); "launch now" that starts all linked items together (F19 §17).

## K. First merchant in Bosnia and Herzegovina (2026-12-03)

**Naming rule:** the spec writes *Republika Srpska* in full (or the subdivision code `BA-SRP`), never "RS", because `RS` is the ISO country code of Serbia. Federation of Bosnia and Herzegovina = `BA-BIH`, Brčko District = `BA-BRC`. All rules in this section are Bosnia and Herzegovina rules.

The first merchant is in Bosnia and Herzegovina (BiH). Together with Monri as the MVP payment provider (C14), this moves launch priorities from Poland to BiH. BiH is outside the EU: EU-only rules in the spec (OSS, Omnibus prior price, EU VAT ID checks via VIES) stay in place for later EU channels but are switched off for a BiH channel.

| # | Topic | What it means for the spec | Status |
|---|---|---|---|
| K1 | **Currency BAM (KM)** | Channel `BA – BAM`. BAM is pegged to EUR (1 EUR = 1.95583 BAM, currency board), so EUR price derivation (C2) is exact; exchange-rate provider: Central Bank of BiH (`cbbh` in F24, next to `nbp`/`ecb`) | Supported by the model; connector row added |
| K2 | **VAT** | Single standard VAT rate of 17 % (BiH Indirect Taxation Authority) with exemptions; prices usually shown gross. F12's reference dataset must include BA in addition to EU countries; F12 flat-rate engine covers it | ➕ F12 reference data (F12.1) |
| K3 | **Payments** | Monri (C14) — Monri supports BAM and is widely used by BiH webshops (Monri reports 9 of 10). Cash on delivery is common in BiH: F16 offline COD and courier COD support (F17) are needed at launch | ✅ Monri is MVP; COD exists in F16/F17 |
| K4 | **Fiscalization** (B13) | **First merchant: Republika Srpska regime.** Republika Srpska Law on Fiscalization (Zakon o fiskalizaciji): fiscal receipts are issued through a *local* receipt processor (works offline) or a *virtual* one in the Tax Administration's fiscalization system (needs a constant connection); a web shop would use the virtual processor. Republika Srpska's rules for online card and cash-on-delivery sales, electronic delivery of the receipt and the moment of fiscalization are **not confirmed**: confirm with Poreska uprava Republike Srpske or the merchant's accountant. Other regimes, for later merchants: the Federation of BiH has adopted a Law on Fiscalization of Transactions with real-time reporting (verification number and QR code on the receipt), reported to cover online stores; Brčko District has its own rules. For every regime, how online card and COD sales are fiscalized and from when **must be confirmed with the tax authority or the merchant's accountant**; sources disagree | ➕ Design pass needed (F18 + F24 `fiscalization` category); gates go-live |
| K5 | **Entity of registration** | FBiH, Republika Srpska or Brčko decides the fiscal regime (K4). Stored as the ISO 3166-2 subdivision in F05 `store_settings.legal_address.country_area` (`BA-SRP`, `BA-BIH`, `BA-BRC`); `fiscal_ba` defaults its regime from it | ✅ **Republika Srpska** (`BA-SRP`) for the first merchant |
| K6 | **Couriers** | BH Pošta (BHPostExpress API, credentials after a service agreement), BEX Express (API), Euro Express and X Express (API availability unconfirmed), Pošta Srpske, HP Mostar. Start with manual rates (MVP) and the two with known APIs | ➕ F24 rows `bh_posta_express`, `bex_express` (P0), others P1 |
| K7 | **Languages** | Content locales `bs-BA`, `hr-BA`, `sr-Latn-BA` (and possibly `sr-Cyrl-BA` for Republika Srpska); all in CLDR, so F05 supports them. Dashboard languages: Bosnian, Croatian, Serbian (Latin), decided 2026-12-22 (D8) | ✅ F26 §5.1 |
| K8 | **Data protection** | BiH Law on Personal Data Protection (Official Gazette 12/2025), aligned with GDPR, applicable from October 2025; supervisory authority: Personal Data Protection Agency. Our GDPR design (F14, F19 consent) applies; data stays in our EU region — confirm the transfer basis (BiH → EU) in the merchant's privacy notice and our DPA | ➕ Legal review before go-live |
| K9 | **Not needed for BiH** | KSeF (B10), Polish connectors (A16 → P1), EU OSS and Omnibus for the BiH channel, VIES for BiH customers (BiH VAT numbers are checked against the national register, no public API known) | Reprioritized |
| K10 | **Monri anywhere in BiH** | Monri must work for merchants registered in any entity (Federation of BiH, Republika Srpska, Brčko District). The payment connector has no entity setting and no entity-specific behaviour: the merchant's Monri contract (local acquirer, BAM and/or EUR) decides what is available. Only fiscalization is entity-specific, and it is a separate connector (K4) | ✅ Decided 2026-12-03; F24 §9.9.1 |

Sources (checked 2026-12-03): Republika Srpska Law on Fiscalization (paragraf.ba, pravobih.com); Monri BAM support and market share (Adobe Commerce marketplace listing, monri.com interview); FBiH fiscalization law (fiscal-requirements.com, vatcalc.com, edicomgroup.com); BiH data protection law (bhas.gov.ba official English text, EDPB letter of 2025-05-06); couriers (wordpress.org WEB387 BH Post Express plugin, BEX Express integration listing). Vendor and blog sources must be checked against the official gazettes before building K4.

