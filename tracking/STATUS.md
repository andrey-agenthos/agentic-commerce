# Status: what is built and what is missing

API and dashboard, by build slice (§16 of each feature spec). **Every pull request that builds or changes a slice updates this file**: a finished slice moves from part 2 or 3 to part 1.

1. [Built](#1-built)
2. [Partly built: what is still missing](#2-partly-built-what-is-still-missing)
3. [Not started](#3-not-started)
4. [Hosting and operation](#4-hosting-and-operation)

Compared with the code and the specs on 2026-12-25, main up to #369. The two shops are in their own repository, `agentic-web-shop`, with their own `tracking/`.

## Taking over an item

1. Pick a row in part 2, 3 or 4. **Waits for** names what has to exist first; **—** means it can start now.
2. The spec link above each table leads to the slice's row: scope, dependencies and acceptance criteria. The `CLAUDE.md` of the repository lists what else to read and when a slice counts as done.
3. Most partly built slices have an "as built" note in their feature spec, with what works today and what was left out.
4. The pull request moves the row: out of part 3 into part 2 or 1, or it shortens what is still missing.

These open the way for the most other rows:

| Slice | Opens |
|---|---|
| F19.2 Tracking ingestion | Recommendation and search statistics, visitor reports, traits and segments by behaviour, tracked referral links |
| F22.13 Order facts, then F22.14 and F22.17 | All sales reports, promotion statistics, sales widgets on the dashboard home |
| F23.1 Import core and F23.2 Bulk operations | Import and export everywhere, bulk changes |
| F02.14 Environment lifecycle | Snapshots, copies, own domains |
| F04.20 Apps core | Apps, their screens and connectors |

## 1. Built

On main. Small leftovers are in the "as built" notes of the feature spec.

### F01 Staff sign-in and accounts

- F01.1 User model & password auth core
- F01.2 Abuse protection
- F01.3 Password reset, magic link, email change
- F01.5 MFA
- F01.6 Sessions, devices, step-up, risk
- F01.8 Org access evaluation

### F02 Organizations, stores, environments, roles

- F02.1 Core tenancy schema
- F02.3 Permission catalog & roles
- F02.4 Role assignments & resolution
- F02.5 Members management
- F02.6 Invitations
- F02.7 Custom roles
- F02.8 Internal provisioning ops
- F02.9 Security policy & ownership
- F02.10 Audit write path
- F02.11 Audit UI & export

### F04 Developer platform

- F04.1 API gateway skeleton
- F04.2 Environment API keys
- F04.3 Key rotation & expiry
- F04.4 Org keys & PATs
- F04.5 List/filter/sort library + optimistic locking
- F04.6 Idempotency middleware
- F04.7 Rate limiting & query cost
- F04.8 Event outbox & relay
- F04.9 Async webhooks core
- F04.10 Webhook reliability
- F04.11 Sync extension framework
- F04.15 Storefront API conventions, CORS & caching
- F04.16 MCP server core
- F04.17 MCP safety
- F04.23 Developer logs

### F05 Store settings, channels, translations

- F05.1 Reference data
- F05.2 Store settings core
- F05.3 Channels core
- F05.4 Channel settings provider registry & wizard
- F05.6 Channel deletion with migration
- F05.7 Locales
- F05.8 Exchange rates
- F05.9 Translation core
- F05.10 Translation dashboard
- F05.13 Staff notification preferences
- F05.14 Default locale change operation

### F06 Attributes and product types

- F06.1 Core schema: attributes & values (predefined types)
- F06.2 Free-value types & validation engine
- F06.4 Attribute groups
- F06.5 Product types
- F06.6 Assignment service & publish gate
- F06.7 Impact analysis & schema-change engine
- F06.8 Conversions
- F06.9 Storefront API & facets
- F06.10 Dashboard: attributes
- F06.11 Attribute field renderer
- F06.12 Dashboard: product types
- F06.15 Attribute editing

### F07 Products and variants

- F07.1 Product & variant core
- F07.2 Attribute integration & publish gate
- F07.3 Channel listings & visibility
- F07.4 Price history & Omnibus
- F07.5 Media
- F07.6 Admin list & filters
- F07.7 Storefront API
- F07.8 Variant matrix generator
- F07.9 Duplicate, change type, bulk ops
- F07.11 Product kinds
- F07.12 Dashboard: product list
- F07.13 Dashboard: product editor
- F07.14 Dashboard: variants grid, matrix modal, variant page
- F07.15 Change-type wizard & duplicate UI
- F07.17 Translations

### F08 Categories, collections, brands, tags

- F08.1 Category core
- F08.2 Tree operations
- F08.3 Product membership
- F08.4 Category pins & listing order
- F08.5 Category facets & storefront
- F08.6 Brands
- F08.7 Tags
- F08.8 Manual collections
- F08.9 Smart collections — rules & full materialization
- F08.10 Incremental materialization & nightly rebuild
- F08.12 Dashboard — collections, brands, tags
- F08.13 MCP composites & AI

### F09 Media

- F09.1 Core data model & CRUD
- F09.2 Upload sessions (direct, multipart, inline)
- F09.3 Common pipeline & image processing
- F09.4 Image delivery & transform service
- F09.5 Usage index & safe delete
- F09.6 Versioning & replace
- F09.7 Private assets & signed URLs
- F09.8 URL import, external video & ZIP import
- F09.13 Media library UI
- F09.14 Asset picker component
- F09.15 Settings & presets UI, MCP composites

### F10 Inventory and warehouses

- F10.1 Warehouses core
- F10.2 Channel assignment & settings
- F10.3 Stock rows, ledger & adjustments
- F10.4 Inventory grid & variant card
- F10.5 Availability engine
- F10.6 Reservations
- F10.7 Allocation, deallocation, deduction, restock
- F10.8 Preorders
- F10.12 Notify-me
- F10.13 Click & collect
- F10.14 External sync
- F10.15 Valuation & reports

### F11 Recommendations, bundles, upsell

- F11.1 Data model & settings
- F11.3 Related products UI
- F11.4 Rules engine
- F11.5 Rules UI
- F11.13 Bundles core
- F11.14 Bundle checkout/order integration
- F11.15 Bundle offers UX
- F11.16 Cart nudges & upsell flavors

### F12 Taxes and price lists

- F12.1 Tax data model & admin
- F12.2 Channel tax config
- F12.3 Flat-rate engine
- F12.7 Price lists core
- F12.8 Price lists UI & import/export
- F12.9 Promotion interplay & storefront pricing
- F12.10 Channel price rules
- F12.11 Tax-mode price conversion

### F13 Discounts, gift cards, store credit

- F13.1 Data model & settings
- F13.2 Predicate library
- F13.3 Promotion CRUD & lifecycle
- F13.4 Materialization & price caches
- F13.5 Engine core: catalogue + order + allocation
- F13.6 Line offers
- F13.7 Shipping & gifts
- F13.8 Eligibility, limits, budgets, combinability
- F13.9 Vouchers & codes
- F13.10 Voucher validation & redemption accounting
- F13.11 Hints, trace & simulator API
- F13.12 Gift cards core
- F13.14 Store credit
- F13.16 UI: promotions
- F13.17 UI: vouchers & code manager
- F13.19 UI: gift cards & store credit

### F14 Customers, wishlists, reviews

- F14.1 Customer core
- F14.2 Dashboard customers list & detail shell
- F14.3 Storefront auth — password & tokens
- F14.5 Account self-service API
- F14.6 Guest profiles, claim, stats & RFM
- F14.7 Customer groups
- F14.11 Wishlists
- F14.12 Reviews core
- F14.14 Review requests & structured data

### F15 Cart and checkout

- F15.1 Checkout core schema & lines
- F15.2 Pricing pipeline skeleton
- F15.3 Addresses & customer
- F15.4 Taxes & price lists integration
- F15.5 Discounts, codes, gift lines, tenders
- F15.6 Delivery
- F15.7 Inventory & problems
- F15.8 Completion
- F15.10 Abandonment, recovery, expiry
- F15.15 F18 reuse

### F16 Payments

- F16.1 Config core
- F16.2 Transaction ledger
- F16.3 Session flow (app gateways)
- F16.4 Connector framework + Monri
- F16.5 Staff actions & capture policies
- F16.6 Offline methods
- F16.7 Funds release

### F17 Shipping and delivery

- F17.1 Zones
- F17.2 Methods & simple rates
- F17.3 Delivery options for checkout
- F17.4 Estimates
- F17.5 Packages & packing
- F17.6 External methods
- F17.7 Carrier accounts & adapter contract
- F17.8 Live rates
- F17.9 Pickup points
- F17.10 Labels

### F18 Orders, fulfillment, returns

- F18.1 Order core schema & read API
- F18.2 Creation from checkout
- F18.3 Payment aggregation
- F18.5 Status engine & cancellation
- F18.6 Fulfillment core
- F18.7 Auto-fulfillment & product kinds
- F18.8 F17 integration
- F18.9 Refunds
- F18.12 Exchanges
- F18.14 Unpaid orders & jobs
- F18.15 Risk & holds
- F18.16 Storefront order API
- F18.17 Import & reissue
- F18.18 Settings UI & home widgets

### F19 Campaigns and automations

- F19.1 Customer data foundations
- F19.7 Providers & sender identities
- F19.8 Consent, topics, suppression
- F19.9 Templates & Liquid
- F19.12 Transactional notifications
- F19.34 Plain-language layer
- F19.35 Ready for marketing

### F20 Loyalty and referrals

- F20.1 Program & member core
- F20.2 Ledger, lots & adjustments
- F20.3 Purchase earning & reversal
- F20.5 Expiry
- F20.6 Tiers
- F20.7 Tier benefits integrations
- F20.8 Rewards catalog & account redemption
- F20.9 Checkout redemption (points and rewards)
- F20.10 Storefront member API
- F20.13 Reporting

### F21 Content, navigation, SEO

- F21.1 Rich-text block model library
- F21.2 Page types
- F21.3 Pages core
- F21.4 URL patterns & seo_settings core
- F21.5 Redirect engine
- F21.6 Route resolution & auto redirects
- F21.7 Menus
- F21.8 SEO meta & structured data
- F21.9 Sitemaps & robots
- F21.10 SEO audit
- F21.11 Storefront content APIs
- F21.13 Dashboard: menus
- F21.14 Dashboard: redirects, SEO settings, audit
- F21.15 MCP composites

### F22 Search and analytics

- F22.1 Search settings data model
- F22.2 Engine adapter contract + built-in engine
- F22.3 Document projection & full rebuild
- F22.4 Incremental indexing
- F22.5 Storefront search & list core
- F22.6 Facets
- F22.7 Merchandising & preview
- F22.8 Synonyms, stop words, typo, zero results, suggestions
- F22.25 Search settings UI

### F24 Integrations

- F24.1 Definitions catalog
- F24.2 Connections & credentials
- F24.4 Adapter runtime
- F24.11 MVP payment connector
- F24.13 P0 messaging connectors

### F25 Dashboard shell

- F25.1 Shell & routing (the context carries the channels and content languages of the environment; the plan and per-member channel limits still wait for F03 and F02.19)
- F25.2 Navigation & permission-aware UI
- F25.3 Org dashboard screens layout
- F25.4 List page framework
- F25.5 Saved views & preferences
- F25.6 Detail/form framework
- F25.7 Shared input components
- Notice with a retry when any part of a page cannot be loaded, and when the session has ended (F25 §12.11)
- F25.8 Channel filter context
- F25.12 Command palette

### F26 Dashboard languages

- F26.1 Message format & tooling
- F26.2 Locale registry & catalog builds
- F26.3 Client runtime
- F26.4 Server runtime & error envelope

### F27 Storefront layouts

- F27.1 Definitions & document library
- F27.2 Storefront clients & definition push
- F27.3 Layouts core
- F27.4 Publish, revisions & preview
- F27.5 Translations
- F27.6 Storefront API
- F27.7 Next.js SDK & CLI

### F30 Hosted checkout

- F30.1 Settings core
- F30.3 Hosted app shell
- F30.4 Handoff
- F30.5 Contact & delivery
- F30.6 Codes, tenders & summary
- F30.7 Payment
- F30.8 Confirmation & order page
- Step by step design of the checkout and the order page (F30 §8.4.1)
- F30.9 Links
- Behaviour when the API or the connection fails, and for finished, expired and invalid checkouts (F30 §16)
- F30.11 Dashboard

## 2. Partly built: what is still missing

On main and usable, without the parts listed here.

### F01 Staff sign-in and accounts: partly built

Spec: [F01 §16](../spec/features/F01-identity-auth.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F01.7 Profile & personal account UI | Avatar upload | — |

### F02 Organizations, stores, environments, roles: partly built

Spec: [F02 §16](../spec/features/F02-organizations-rbac.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F02.2 Organization CRUD & switcher | Organization settings form in the dashboard | — |
| F02.13 Store & environment provisioning | Create store and the store detail tabs in the dashboard | — |

### F04 Developer platform: partly built

Spec: [F04 §16](../spec/features/F04-developer-platform.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F04.14 API versioning & changelog | Version transforms, deprecation headers | — |
| F04.19 MCP composite tools | Composites of the modules that have none yet | The modules concerned |

### F05 Store settings, channels, translations: partly built

Spec: [F05 §16](../spec/features/F05-store-settings-channels.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F05.5 Channel copy listings & currency change | Price conversion on a currency change | — |

### F06 Attributes and product types: partly built

Spec: [F06 §16](../spec/features/F06-attributes-product-types.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F06.3 Reference types | New name of a renamed product, category, collection or brand in saved references (pages work), names in the shopper's language | — |

### F07 Products and variants: partly built

Spec: [F07 §16](../spec/features/F07-products-variants.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F07.10 SEO & JSON-LD | `product.seo_preview`, `product.structured_data` | — |

### F08 Categories, collections, brands, tags: partly built

Spec: [F08 §16](../spec/features/F08-categories-collections.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F08.11 Dashboard — categories | The tree with drag and drop, products with pins, filters and SEO are built. Missing: import and export of the tree; channel, brand and type columns, filters and bulk actions in the products of a category; layout key, external reference, metadata, history and "used in" on the page; loading per level for trees over 2 000 categories | F23.1 for import and export |

### F10 Inventory and warehouses: partly built

Spec: [F10 §16](../spec/features/F10-inventory-warehouses.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F10.9 Transfers | Operations and screens are built. Missing: packing slip PDF (`stock_transfer.packing_slip`); carrier list from shipping instead of free text; who did each step in the detail; bulk cancel of drafts and list export | PDF rendering (F09) for the packing slip; F23.7 for the export |
| F10.10 Stocktakes | Operations and screens are built (counting, review, CSV of the differences). Missing: printable count sheet (`stocktake.export_count_sheet`); assigned counters with notices; scope by category, brand or ABC class; camera scanning; note per line; value of the differences; counts that survive a closed tab | PDF rendering (F09) for the count sheet |
| F10.11 Availability events | Home cards for low stock, incoming transfers and open stocktakes are built (F25.10). Missing: the out of stock card with the affected products per channel (F10 §12.13) | — |

### F11 Recommendations, bundles, upsell: partly built

Spec: [F11 §16](../spec/features/F11-crosssell-upsell-bundles.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F11.2 Manual relations API | Import and export (F23) | F23.1, F23.7 |
| F11.6 Co-purchase & co-view mining | Co-view, co-cart and view-then-buy (needs F19.2 events), statistics per channel | F19.2 |
| F11.7 Recommendation read path | Boost for viewed products, trending and recently viewed sources (need F19.2 events) | F19.2 |
| F11.8 Placements admin & A/B | Click and revenue columns, experiment results (needs F11.9) | F11.9 |
| F11.12 Suggestions inbox & feedback loop | Underperforming tab (needs F11.9), AI thresholds and budget (need F11.11) | F11.9, F11.11 |
| F11.18 Email helper & overview page | Email helper (needs F19), AI budget (needs F11.11) | F19 templates, F11.11 |

### F12 Taxes and price lists: partly built

Spec: [F12 §16](../spec/features/F12-taxes-price-lists.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F12.4 VAT validation & reverse charge | VIES check, reverse charge and the dashboard tab work. Missing: using the VAT ID saved on the customer when the checkout has none, and checking it when the customer changes; stopping the checkout when VIES does not answer (`block_checkout`); a second check 24 h later that flags the order (`VAT_ID_INVALID_AFTER_ORDER`); registers of the UK and Switzerland; deleting checks after 10 years; the yearly EU sales meter | F14 port, F15, F24, F12.12 |
| F12.5 Exemptions | Staff side is complete (list, review, certificates, customer card). Missing: a screen in the shop where a customer sends a certificate (`tax_exemption.submit` and `tax_exemption.list_mine` exist), exemption codes for tax apps, exempting a single order | F12.6, F18 |

### F13 Discounts, gift cards, store credit: partly built

Spec: [F13 §16](../spec/features/F13-discounts-giftcards.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F13.13 Gift card purchase, delivery, expiry, bulk, liability | Editor for the default expiry of gift cards and store credit in Settings | — |
| F13.18 UI: simulator & performance | Performance columns on the promotions list (need F13.15); the simulator page and the promotion Test button are built | F13.15 |

### F14 Customers, wishlists, reviews: partly built

Spec: [F14 §16](../spec/features/F14-customers-reviews.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F14.4 Passwordless & social & passkeys | Sign-in without a password, social sign-in and passkeys for shoppers | — |
| F14.8 Impersonation | The operation and the dialog | — |
| F14.10 GDPR | Export and erasure work across all modules, from the admin and for a signed-in shopper through the API. Missing: the "download my data" part of the account page in the shop; requests by a guest in the shop, confirmed by email (staff create them today); exports over 10 MB; the staff alert `customer.gdpr_request`; saved payment methods, once they exist. Details: [F14, build notes F14.10](../spec/features/F14-customers-reviews.md#16-build-slices) | Saved payment methods: F16.8; the rest: — |
| F14.13 Moderation & filters | Moderation of single review photos: reviews have none until shoppers can upload (F09) | Upload for shoppers (F09) |

### F15 Cart and checkout: partly built

Spec: [F15 §16](../spec/features/F15-cart-checkout.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F15.9 Payments coupling & auto-complete | Reservation kept for the payment session, alert "paid but not completed" | — |
| F15.12 Extras & abuse | Gift wrap, captcha, rate limits, price override hook | — |
| F15.13 Admin API & MCP | Convert to draft order, send recovery, MCP composites | — |

### F16 Payments: partly built

Spec: [F16 §16](../spec/features/F16-payments.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F16.10 Risk & fraud | Own risk rules (only the provider's risk is read) | — |
| F16.11 Dashboard | Gateway wizard, payments per channel, transactions list | — |

### F17 Shipping and delivery: partly built

Spec: [F17 §16](../spec/features/F17-shipping-delivery.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F17.11 Tracking | Carrier webhooks, polling of tracking numbers typed by hand, live tracking status on the shopper's order page, printing several labels at once. The Shipments list, timeline and manual statuses work without a carrier | Carrier API documentation (webhooks, polling); stored label files (F09) for printing; the shopper's page can start |

### F18 Orders, fulfillment, returns: partly built

Spec: [F18 §16](../spec/features/F18-orders-fulfillment-returns.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F18.4 Draft orders | Payment link (F16) | Card payments (F16) |
| F18.10 Order editing | Payment link or saved card for the difference (F16) | F16.8 |
| F18.11 Returns | Return labels (F17), carrier arrival, photos added at receipt | F17 labels, F09 upload |
| F18.13 Invoices & credit notes | Invoicing connectors (F24) | F24 connectors |

### F19 Campaigns and automations: partly built

Spec: [F19 §16](../spec/features/F19-campaigns-automation.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F19.5 Segment grammar & evaluator | Static audiences, CSV, export | — |
| F19.10 Visual email builder | MJML, sections, themes, the remaining blocks | — |
| F19.11 Send pipeline & tracking | SMS short links, failover to a second provider | — |
| F19.13 Journey model & validation | Node types of the later slices (holdout, A/B, split, wait for event) | — |
| F19.14 Journey executor core | Migrating running enrollments to a new version | — |
| F19.15 Journey action nodes | Email, discount code and check steps are built; the other actions | — |
| F19.18 Journey canvas UI | Version history, statistics on the canvas | — |
| F19.19 Broadcasts | Time-zone sending, throttling, A/B test, test send, choice of sender | — |
| F19.20 Attribution & analytics | Goals, holdout lift, analytics operations and dashboards | F19.2, F22 |
| F19.21 Recipes framework + R1–R8 | Four ready-made automations are built; the other recipes, email texts in the setup form | F19.16 |

### F20 Loyalty and referrals: partly built

Spec: [F20 §16](../spec/features/F20-loyalty-referrals.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F20.4 Earn rules engine | Custom event points and customer segments on rules (both need F19) | F19.2, F19.6 |
| F20.11 Referral core | The tracked click on a referral link (needs F19 tracking) | F19.2 |
| F20.12 Referral fraud & review | Scoring (e-mail, velocity, delivery address, gift cards), review queue, approve and reject are built; F19 identity signals (device, IP), payment fingerprints (F16) | F19.2, F16 |
| F20.14 Import/export & MCP composites | Import and export jobs (need F23) | F23.1, F23.7 |
| F20.15 Setup wizard & member UI | Saved views of the members list, link to the person profile (F19) | F19.3 |

### F21 Content, navigation, SEO: partly built

Spec: [F21 §16](../spec/features/F21-content-navigation-seo.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F21.12 Dashboard: content models & pages | Machine translation (needs the translation jobs of F05) | F05.11 |

### F22 Search and analytics: partly built

Spec: [F22 §16](../spec/features/F22-search-analytics.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F22.10 Query log & search analytics | Click, add-to-cart and order attribution (needs the storefront event tracking of F19) | F19.2 |
| F22.13 Analytics foundation: ledger & order facts | Order facts, exchange rates, refunds | — |
| F22.14 Daily rollups & jobs | Daily sales and customer totals | F22.13 |

### F24 Integrations: partly built

Spec: [F24 §16](../spec/features/F24-integrations.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F24.10 Storefront address ops & address adapters | Address autocomplete, Google Address Validation | — |
| F24.12 P0 shipping connectors (BiH) | Tested against a fake API only; the carriers' API documentation is awaited | Carrier API documentation |

### F25 Dashboard shell: partly built

Spec: [F25 §16](../spec/features/F25-dashboard-shells.md#16-build-slices), as built note in [§12.4](../spec/features/F25-dashboard-shells.md#124-home-)

| Slice | Still missing | Waits for |
|---|---|---|
| F25.10 Home & layouts | The home page, arranging it and the defaults per role and store are built, with 11 cards (orders, returns, deliveries, stock, transfers, stocktakes, checkouts, reviews, loyalty, quick actions). Missing cards: sales overview, top products, sales by channel and automations with the period selector; open disputes; recent activity; setup guide; notifications; integration problems; app cards. Also a warehouse and channel setting per card, and the time of the last refresh | F22.21 for sales; F16 for disputes; F25.14, F25.11, F25.9, F24 and F25.15 for the others; the settings can start |

### F26 Dashboard languages: partly built

Spec: [F26 §16](../spec/features/F26-ui-localization.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F26.5 User & org language settings | Organization language in the dashboard, staff emails in the recipient's language | — |
| F26.8 Storefront messages | Overrides per environment with their screen, cloning | — |
| F26.11 Launch translations | Bs, hr and sr are done; the other launch languages | Translators |

### F30 Hosted checkout: partly built

Spec: [F30 §16](../spec/features/F30-hosted-checkout.md#16-build-slices)

| Slice | Still missing | Waits for |
|---|---|---|
| F30.2 Hosts, keys & readiness | Custom and platform subdomains (needs F02.19) | F02.19 |
| F30.12 Hardening & compliance | Required pay-button wording protected from overrides (DE, AT), analytics `surface` (needs F19), end-to-end tests across PSPs (needs F16), alert on blocked scripts (at deployment) | F19.2, F16 (each for its part) |

## 3. Not started

### F01 Staff sign-in and accounts: not started

Spec: [F01 §16](../spec/features/F01-identity-auth.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F01.4 Social OAuth | Staff sign in with Google, GitHub or Microsoft and connect those accounts | — |
| F01.9 SSO connections & domains | Company single sign-on (SAML, OIDC) with verified domains | — |
| F01.10 SSO enforcement, break-glass & JIT | Making SSO required, emergency access for owners, accounts created on first sign-in | F01.9 |
| F01.11 SCIM 2.0 | Staff accounts and roles kept in sync by the company's directory (SCIM) | F01.10 |
| F01.12 Support access & impersonation | Time-limited access for platform support, approved by the customer, with a banner and audit | — |
| F01.13 Account deletion & lifecycle sweepers | Staff delete their own account; cleanup of old sessions, tokens and unverified accounts | — |
| F01.14 Entitlement downgrade handling | What happens to SSO, SCIM and support access when the plan is lowered | F01.9–F01.12, F03.1 |

### F02 Organizations, stores, environments, roles: not started

Spec: [F02 §16](../spec/features/F02-organizations-rbac.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F02.12 Audit streaming | Sending the audit log to an outside system (S3, Datadog, Splunk…) | — |
| F02.14 Environment lifecycle | Maintenance mode, change of environment type, deletion with a grace period for environments, stores and organizations | — |
| F02.15 Snapshots & restore | Automatic and manual snapshots of an environment and restoring them | F02.14 |
| F02.16 Reset | Emptying an environment or filling it with sample data | F02.15 |
| F02.17 Clone | Copying an environment, with secrets removed and personal data anonymized | `export`/`import` of each module |
| F02.18 Configuration promotion | Moving configuration from staging to production with a preview of the differences and rollback | F02.15, F02.17 |
| F02.19 Custom domains | A merchant's own domain added in the dashboard: DNS check, certificate, routing | F02.14, hosting |
| F02.20 Versions & upgrades | Platform versions per environment, planned upgrades and maintenance windows | F02.14, F02.15 |
| F02.21 MCP & polish | MCP tools for long operations, command palette actions, security checklist | F02.12–F02.20 |
| F02.22 Store role templates | Ready-made store roles to start from (v1.1) | F02.21 |

### F03 Platform billing: not started

Spec: [F03 §16](../spec/features/F03-billing-usage.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F03.1 Catalog & entitlement engine | Plans, prices and limits, and the check other modules call before a paid feature | — |
| F03.2 Billing account & VAT | Billing details of an organization and VAT number check | F03.1 |
| F03.3 Provider adapter & payment methods | Payment provider (Stripe) and saved payment methods for the platform's own invoices | F03.2 |
| F03.4 Subscriptions core | Trial, start, change and proration of a subscription | F03.3 |
| F03.5 Usage ingestion & aggregation | Counting usage (orders, API calls, messages, storage) | F03.1 |
| F03.6 Meter producers wiring | Each module reports its usage | F03.5 |
| F03.7 Invoicing engine | Monthly invoices with tax, numbering and PDF | F03.4, F03.5 |
| F03.8 Collection & dunning | Charging invoices, retries and reminders for unpaid ones | F03.7 |
| F03.9 Quota enforcement & alerts | Limits, spending caps and usage alerts | F03.5 |
| F03.10 Credits, credit notes & contracts | Credits, credit notes and enterprise contracts | F03.7 |
| F03.11 Cancellation, High Tide & lifecycle | Cancelling, reactivating and price changes | F03.8 |
| F03.12 UI: Overview, Plans, Change-plan modal, Cancel flow, banners | Dashboard: billing overview, plans, change and cancel | F03.4 |
| F03.13 UI: Usage, Quotas, Alerts | Dashboard: usage, limits, alerts | F03.9 |
| F03.14 UI: Invoices, Payment methods, Billing details | Dashboard: invoices, payment methods, billing details | F03.7 |
| F03.15 Reconciliation & platform admin console | Reconciliation and the console for platform staff | F03.8, F03.10 |

### F04 Developer platform: not started

Spec: [F04 §16](../spec/features/F04-developer-platform.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F04.12 OAuth 2.1 AS core | Outside apps and AI clients connect through OAuth with a consent screen | — |
| F04.13 DCR & CIMD | OAuth clients that register themselves | F04.12 |
| F04.18 MCP resources, prompts, org endpoint | MCP resources, prompts and an endpoint for the whole organization | — |
| F04.20 Apps core | Installing apps, their permissions, tokens and webhooks | — |
| F04.21 App extensions & bridge | App screens inside the dashboard | F04.20 |
| F04.22 App health & problems | App health checks, problems and the app catalog | F04.20 |
| F04.24 Store dashboard developer UI | Dashboard: API keys, webhooks, logs and apps of a store. | F04.12, F04.20 for their parts; the rest can start |
| F04.25 Org dashboard developer UI | Dashboard: developer pages of the organization | F04.12, F04.13 |

### F05 Store settings, channels, translations: not started

Spec: [F05 §16](../spec/features/F05-store-settings-channels.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F05.11 Translation jobs & glossary | Machine translation of content with a glossary and review | An AI or translation provider (F24) |
| F05.12 XLIFF/CSV exchange | Sending content to a translation agency and back (XLIFF, CSV) | F05.11, F23.1, F23.7 |

### F06 Attributes and product types: not started

Spec: [F06 §16](../spec/features/F06-attributes-product-types.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F06.13 MCP & AI tools | AI help with product types and attribute values, safer MCP confirmations | — |
| F06.14 Storefront preview & product-type filter | Preview of a product type as the shopper sees it, filter by product type (v1.1) | — |

### F07 Products and variants: not started

Spec: [F07 §16](../spec/features/F07-products-variants.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F07.16 AI content & MCP composites | AI product texts and MCP tools for product work | — |
| F07.18 Search document & integrations | Product data document for search and the other modules, the daily job that purges products 30 days after deletion (BR-F07-50; `product.purge` by hand works, stock included) | — |

### F09 Media: not started

Spec: [F09 §16](../spec/features/F09-media-assets.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F09.9 Video & audio pipeline | Video and audio: conversion, poster, captions | — |
| F09.10 3D, spin & document pipelines | 3D models, 360° views and PDF preview | — |
| F09.11 Metering, quotas & licensing | Storage and traffic measurement, limits, image license expiry | F03.5 for billing; storage totals can start |
| F09.12 AI & app extension points | AI alt texts and image actions by apps | F04.20 |

### F11 Recommendations, bundles, upsell: not started

Spec: [F11 §16](../spec/features/F11-crosssell-upsell-bundles.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F11.9 Tracking & attribution | Clicks and revenue of recommendations | F19.2 |
| F11.10 AI: embeddings & similarity | Similar products found by AI | An AI provider (F24) |
| F11.11 AI: LLM complements & category map | AI suggestions of complementary products | F11.10 |
| F11.17 Post-purchase one-click upsell | One-click offer after payment | F16.8 |

### F12 Taxes and price lists: not started

Spec: [F12 §16](../spec/features/F12-taxes-price-lists.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F12.6 Tax app extension point | Tax calculated by an outside app | — |
| F12.12 Tax reports contract | Tax reports, OSS threshold | F22.17 |

### F13 Discounts, gift cards, store credit: not started

Spec: [F13 §16](../spec/features/F13-discounts-giftcards.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F13.15 Stats | Statistics of promotions and codes | F22.13 |
| F13.20 Sync extension points & MCP composites | Outside discount, code and gift card checks; MCP tools | — |

### F14 Customers, wishlists, reviews: not started

Spec: [F14 §16](../spec/features/F14-customers-reviews.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F14.9 Duplicates & merge | Finding and merging duplicate customers | — |
| F14.16 Customer types | Customer types with their own fields (for example company, club, school) | — |
| F14.15 MCP composite tools & dashboard widgets | MCP tools for customers and reviews, more cards on the customer page | — |

### F15 Cart and checkout: not started

Spec: [F15 §16](../spec/features/F15-cart-checkout.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F15.11 Express checkout | Apple Pay, Google Pay and PayPal buttons before the checkout | Wallet support in F16 |
| F15.14 Dashboard | Dashboard: list and detail of checkouts, checkout settings per channel | — |

### F16 Payments: not started

Spec: [F16 §16](../spec/features/F16-payments.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F16.8 Saved methods & off-session | Saved cards and charging them later | A card provider in production use |
| F16.9 Disputes | Card disputes: alerts, evidence, dashboard | A card provider in production use |
| F16.12 Additional connectors | More payment providers (Stripe, PayPal…), one slice each | — |
| F16.13 Reconciliation v1 & MCP composite | Comparing payments with the provider's report, list of payments needing attention | — |

### F17 Shipping and delivery: not started

Spec: [F17 §16](../spec/features/F17-shipping-delivery.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F17.12 Local delivery | Local delivery by postal code or distance | A geocoder (F24) for distance; postal codes can start |
| F17.13 Reference adapters | InPost, DHL, DPD and Orlen (Poland) | Carrier accounts |

### F19 Campaigns and automations: not started

Spec: [F19 §16](../spec/features/F19-campaigns-automation.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F19.2 Tracking ingestion | Collecting what visitors do in the shop (views, cart, search), with consent. Many reports and recommendations wait for it | — |
| F19.3 Domain projection & person timeline | One timeline per person: orders, visits, messages | F19.2 |
| F19.4 Computed traits | Calculated traits: value, frequency, favourites, best sending time | F19.3 |
| F19.6 Segment membership engine | Segments that update themselves, with enter and leave events | F19.5 is partly built; F23.1 for CSV |
| F19.16 Advanced timing & triggers | More triggers and timing: dates, schedules, waiting, A/B winner | F19.4 |
| F19.17 Test & simulate | Test send and simulation of an automation | F19.16 for its nodes |
| F19.22 Recipes R9–R23 | Recipes R9 to R23 | F19.21 is partly built |
| F19.23 In-app, push, WhatsApp & Viber channels | Push, in-app, WhatsApp and Viber messages | Accounts with the channel providers |
| F19.24 MCP composite tools & merge | MCP tools for marketing, merging people | F19.6 |
| F19.26 Auto-capture & enrichment | Events recorded by the API itself, without a script in the shop | F19.2 |
| F19.27 Tracking health | Checks that tracking works | F19.26 |
| F19.28 Storefront analytics SDK | Analytics package for the shops | F19.26 |
| F19.25 Channel languages & template variables | Language per channel, shared template variables (v1.1) | — |
| F19.29 Campaign core & links | A campaign that holds its broadcasts, automations and promotions together | — |
| F19.30 Campaigns area & UTM inheritance | Campaigns area in the dashboard, links with UTM tags | F19.29 |
| F19.31 Calendar & launch check | Campaign calendar and check before the start | F19.29 |
| F19.32 Campaign results | Campaign results | F19.29, F22.15, F22.27 |
| F19.33 Campaign MCP composites | MCP tools for campaigns | F19.29 |

### F22 Search and analytics: not started

Spec: [F22 §16](../spec/features/F22-search-analytics.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F22.9 Popularity & personalization | Ranking by popularity and by the shopper's interests | F22.14, F19.2 |
| F22.11 Admin index & command palette | Search across orders, customers and products in the dashboard | — |
| F22.12 External engine adapters | Algolia, Typesense or Meilisearch instead of the built-in search | — |
| F22.15 Sessions & funnel | Visits and the path from view to order | F22.26 |
| F22.16 Inventory analytics | Stock reports: aging, days of cover, lost sales | F22.14 |
| F22.17 Analytics query engine & MCP | One query engine for all reports | F22.14 |
| F22.18 Standard reports & viewer | Standard reports and their screen (sales, products, customers) | F22.17; F23.7 for export |
| F22.19 Report builder & saved reports | Building and saving own reports | F22.18 |
| F22.20 Scheduled reports | Reports sent by email on a schedule | F22.19 |
| F22.21 Overview, live view & widgets | Analytics overview and live view | F22.17 |
| F22.22 Finance reports | Taxes, payments, liabilities and shipping margin | F22.17 |
| F22.23 Attribution reports | Revenue by automation, recommendation and search | F22.17, F19.2 |
| F22.24 External analytics forwarding | Events sent from the server to GA4, Meta and TikTok | F22.15 |
| F22.26 Event analytics store & sessions | Store for visit events, sessions | F22.14, F19.2 |
| F22.27 Traffic sources & behaviour reports | Where visitors come from and what they view | F22.17, F22.26 |
| F22.28 Multi-touch attribution | Revenue shared across several visits (v1.1) | F22.17, F22.26 |
| F22.29 Paths & customer habits | Paths and buying habits (v1.1) | F22.17, F22.26, F19.4 |
| F22.30 Warehouse export | Export to BigQuery, Snowflake or S3 (v1.1) | F22.26, F24.6 |
| F22.31 Insights | Automatic explanation of changes in the numbers (v1.1) | F22.17, F22.27 |
| F22.32 Session replay link-out | Links to session recordings (v1.1) | F22.26, F19.28 |

### F23 Import, export, bulk operations: not started

Spec: [F23 §16](../spec/features/F23-import-export-bulk.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F23.1 Import framework core | Reading CSV, Excel and JSON files, column mapping, checks | — |
| F23.2 Bulk operation framework | Changing many records at once with preview, progress and undo | — |
| F23.3 Import commit via bulk ops | Saving an import, with resume and undo | F23.1, F23.2 |
| F23.4 Products importer & exporter | Import and export of products | F23.3 |
| F23.5 Catalog structure importers | Import and export of categories, brands, translations, pages, menus | F23.3 |
| F23.6 Commerce importers | Import and export of customers, stock, prices, codes, points, redirects | F23.3 |
| F23.7 Export engine | Export engine: file formats, column choice, download links | F23.1 |
| F23.8 Scheduled exports | Exports on a schedule to email, SFTP or cloud storage | F23.7 |
| F23.9 Bulk operation catalog — catalog ops | Bulk changes in the catalog: prices, status, categories | F23.2 |
| F23.10 Bulk operation catalog — other ops | Bulk changes elsewhere: stock, customers, codes, media | F23.2 |
| F23.11 Migration adapters | Moving from Shopify, WooCommerce, Magento or Saleor | F23.4–F23.6 |
| F23.12 Dashboard: job center, import wizard, export dialog | Dashboard: jobs, import wizard, export dialog | F23.3, F23.7 |
| F23.13 Dashboard: bulk dialogs, schedules, migration wizard | Dashboard: bulk dialogs, schedules, migration wizard | F23.8–F23.11 |
| F23.14 MCP composites | MCP tools for import, export and bulk changes | F23.2, F23.4, F23.7 |

### F24 Integrations: not started

Spec: [F24 §16](../spec/features/F24-integrations.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F24.3 OAuth connector auth | Connecting services that sign in with OAuth | — |
| F24.5 Inbound webhooks | Receiving webhooks from connected services | — |
| F24.6 Sync engine | Regular two-way sync with an outside system | — |
| F24.7 Mappings | Mapping of values and categories between systems | F24.6 |
| F24.8 App-based connectors | Connectors delivered by apps | F04.20 |
| F24.9 Feed engine | Product feeds (Google, Meta, price comparison) | F24.7 |
| F24.14 P0 fiscalization (BiH) | Fiscal receipts for Republika Srpska | Rules confirmed by the accountant or tax authority |
| F24.15 P0 feed connector | Google Merchant Center | F24.9 |
| F24.16 Environment clone & lifecycle hooks | What happens to connections when an environment is copied or deleted | F02.14, F02.17 |
| F24.17 P1 connectors | Further connectors, one slice each | Accounts with each service |
| F24.18 Contract test kit | Test kit for people who write connectors | — |

### F25 Dashboard shell: not started

Spec: [F25 §16](../spec/features/F25-dashboard-shells.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F25.9 Notification inbox & router | Notifications in the dashboard, by email and Slack | — |
| F25.11 Setup guide | Setup guide with steps that tick themselves off | — |
| F25.13 Job tracker & toasts | One place for running jobs and their progress | F23 for import and bulk jobs; the rest can start |
| F25.14 Activity feed | Feed of recent changes made by staff | — |
| F25.15 App extension mounts | Places in the dashboard where apps show their screens | F04.21 |
| F25.16 AI assistant panel | AI assistant in the dashboard | An AI provider (F24) |
| F25.17 Responsive & mobile flows | Dashboard on phones, packing orders on a phone | — |
| F25.18 Accessibility & i18n hardening | Accessibility and language checks across the dashboard | Screens of the other slices |

### F26 Dashboard languages: not started

Spec: [F26 §16](../spec/features/F26-ui-localization.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F26.6 Translation management console | Console for translating the dashboard texts | — |
| F26.7 Organization terminology overrides | An organization's own words for dashboard terms | F26.6 helps, not required |
| F26.9 Apps & connectors localization | Texts of apps and connectors in the user's language | F04.20 |
| F26.10 RTL & expansion hardening | Right-to-left languages and long texts | — |

### F27 Storefront layouts: not started

Spec: [F27 §16](../spec/features/F27-storefront-layouts.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F27.8 Dashboard: storefronts | Dashboard: list and settings of storefronts | — |
| F27.9 Dashboard: layout form editor | Dashboard: editing the shop's layout with forms | — |
| F27.10 Reference index & "used in" | Which layouts use a product, category or image; warning before deletion | — |
| F27.11 Visual editor | Visual editing on a live preview | F27.9 |
| F27.12 Scheduling & section visibility | Sections and layouts that appear on a date or for a customer group | — |
| F27.13 Shared sections & saved presets | One section used in several layouts | — |
| F27.14 Promotion & import/export | Moving layouts between environments, import and export | F02.18, F23.1 |
| F27.15 Definition migrations | Automatic update of saved layouts when a section's fields are renamed | — |

### F30 Hosted checkout: not started

Spec: [F30 §16](../spec/features/F30-hosted-checkout.md#16-build-slices)

| Slice | What it brings | Waits for |
|---|---|---|
| F30.10 Express wallets | Apple Pay, Google Pay and PayPal on the hosted checkout | F15.11 |

## 4. Hosting and operation

Needed before the platform runs outside a developer's machine. These are not build slices; the decisions are in [04 §7](../spec/04-tech-stack.md#7-infrastructure).

| Item | State today | Waits for |
|---|---|---|
| Hosting of the API, worker, dashboard and hosted checkout | Runs locally only. The spec plans Railway in the EU | Choice of the host and an account |
| Docker images for the API, worker, migrations, dashboard and hosted checkout | None in the repository | — |
| Media in object storage (Cloudflare R2) | `MEDIA_STORAGE` knows `memory` and `fs` only; the storage port is `apps/api/src/media/ports.ts`. With `fs` a browser cannot upload directly. The S3 client is recorded in 04 §9 first | — (an R2 account to run it) |
| Domains and certificates for the dashboard, API, checkout and shops | None. F02.19 is only for domains that merchants add themselves | Hosting |
| Sending email from the store's own address | Connectors are built (F24.13) | An account with a provider and DNS records |
| Database backups | None. F02.15 is a snapshot of one environment, not a backup of the database | Hosting |
| Error reports and log alerts (Sentry, 04 §7.3) | Not connected. The hosted checkout already logs `csp_violation` for an alert (F30.12) | Hosting |
| Packages the shops build with (`contracts`, `sdk-storefront`, `rich-text`) | Linked from a checkout of this repository, not published | Decision: publish them or keep both checkouts |
