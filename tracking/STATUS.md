# Status: what is built and what is missing

API and dashboard, by build slice (§16 of each feature spec). **Every pull request that builds or changes a slice updates this file**: a finished slice moves from part 2 or 3 to part 1.

1. [Built](#1-built)
2. [Partly built: what is still missing](#2-partly-built-what-is-still-missing)
3. [Not started](#3-not-started)

Compared with the code and the specs on 2026-12-25, main up to #333.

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
- F06.3 Reference types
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
- F11.13 Bundles core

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
- F20.5 Expiry
- F20.9 Checkout redemption
- F20.10 Storefront member API

### F21 Content, navigation, SEO

- F21.1 Rich-text block model library
- F21.2 Page types
- F21.4 URL patterns & seo_settings core
- F21.5 Redirect engine
- F21.7 Menus
- F21.8 SEO meta & structured data
- F21.13 Dashboard: menus
- F21.14 Dashboard: redirects, SEO settings, audit
- F21.15 MCP composites

### F22 Search and analytics

- F22.1 Search settings data model
- F22.2 Engine adapter contract + built-in engine
- F22.3 Document projection & full rebuild
- F22.4 Incremental indexing
- F22.5 Storefront search & list core
- F22.7 Merchandising & preview
- F22.25 Search settings UI

### F24 Integrations

- F24.1 Definitions catalog
- F24.2 Connections & credentials
- F24.4 Adapter runtime
- F24.11 MVP payment connector
- F24.13 P0 messaging connectors

### F25 Dashboard shell

- F25.1 Shell & routing
- F25.2 Navigation & permission-aware UI
- F25.3 Org dashboard screens layout
- F25.4 List page framework
- F25.5 Saved views & preferences
- F25.6 Detail/form framework
- F25.7 Shared input components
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
- F30.7 Payment
- F30.8 Confirmation & order page
- F30.9 Links
- F30.11 Dashboard

## 2. Partly built: what is still missing

On main and usable, without the parts listed here.

### F01 Staff sign-in and accounts: partly built

| Slice | Still missing |
|---|---|
| F01.7 Profile & personal account UI | Avatar upload |

### F02 Organizations, stores, environments, roles: partly built

| Slice | Still missing |
|---|---|
| F02.2 Organization CRUD & switcher | Organization settings form in the dashboard |
| F02.13 Store & environment provisioning | Create store and the store detail tabs in the dashboard |

### F04 Developer platform: partly built

| Slice | Still missing |
|---|---|
| F04.14 API versioning & changelog | Version transforms, deprecation headers |
| F04.19 MCP composite tools | Composites of the modules that have none yet |

### F05 Store settings, channels, translations: partly built

| Slice | Still missing |
|---|---|
| F05.5 Channel copy listings & currency change | Price conversion on a currency change |

### F07 Products and variants: partly built

| Slice | Still missing |
|---|---|
| F07.10 SEO & JSON-LD | `product.seo_preview`, `product.structured_data` |

### F08 Categories, collections, brands, tags: partly built

| Slice | Still missing |
|---|---|
| F08.11 Dashboard — categories | Drag and drop in the tree, detail tabs (products, facets, SEO) |

### F10 Inventory and warehouses: partly built

| Slice | Still missing |
|---|---|
| F10.9 Transfers | Dashboard screens |
| F10.10 Stocktakes | Dashboard screens |
| F10.11 Availability events | Dashboard home widgets |

### F11 Recommendations, bundles, upsell: partly built

| Slice | Still missing |
|---|---|
| F11.2 Manual relations API | Evidence, import and export, approving by filter |
| F11.4 Rules engine | Rule templates as generators, re-runs on category and attribute changes |
| F11.5 Rules UI | Template picker, category map editor |
| F11.6 Co-purchase & co-view mining | Co-view, co-cart and view-then-buy (needs F19.2 events), statistics per channel |
| F11.7 Recommendation read path | `exclude_purchased_within_days`, personalization, margin filters |
| F11.8 Placements admin & A/B | Click and revenue columns, experiment results (needs F11.9) |
| F11.12 Suggestions inbox & feedback loop | Conflicts and Underperforming tabs, evidence card, bulk approve by confidence |
| F11.14 Bundle checkout/order integration | Bundle tab in the product editor, returns of an incomplete bundle |
| F11.15 Bundle offers UX | Schedule and budget fields in the wizard |
| F11.16 Cart nudges & upsell flavors | Bestsellers fallback, repurchase interval from order history |
| F11.18 Email helper & overview page | Email helper, full health checklist |

### F12 Taxes and price lists: partly built

| Slice | Still missing |
|---|---|
| F12.4 VAT validation & reverse charge | Dashboard tab |
| F12.5 Exemptions | Dashboard tab, card on the customer page |

### F13 Discounts, gift cards, store credit: partly built

| Slice | Still missing |
|---|---|
| F13.13 Gift card purchase, delivery, expiry, bulk, liability | Editor for the default expiry of gift cards and store credit in Settings |
| F13.18 UI: simulator & performance | Performance columns on the promotions list (need F13.15); the simulator page and the promotion Test button are built |

### F14 Customers, wishlists, reviews: partly built

| Slice | Still missing |
|---|---|
| F14.4 Passwordless & social & passkeys | Sign-in without a password, social sign-in and passkeys for shoppers |
| F14.8 Impersonation | The operation and the dialog |
| F14.13 Moderation & filters | External moderation hook, moderation of review photos |

### F15 Cart and checkout: partly built

| Slice | Still missing |
|---|---|
| F15.9 Payments coupling & auto-complete | Reservation kept for the payment session, alert "paid but not completed" |
| F15.12 Extras & abuse | Gift wrap, captcha, rate limits, price override hook |
| F15.13 Admin API & MCP | Convert to draft order, send recovery, MCP composites |

### F16 Payments: partly built

| Slice | Still missing |
|---|---|
| F16.10 Risk & fraud | Own risk rules (only the provider's risk is read) |
| F16.11 Dashboard | Gateway wizard, payments per channel, transactions list |

### F17 Shipping and delivery: partly built

| Slice | Still missing |
|---|---|
| F17.11 Tracking | Shipments list and timeline in the dashboard, carrier webhooks |

### F18 Orders, fulfillment, returns: partly built

| Slice | Still missing |
|---|---|
| F18.4 Draft orders | Payment link, quick create of a customer, pickup points, notes and tags |
| F18.10 Order editing | Payment link or saved card for the difference, edits of pickup orders |
| F18.11 Returns | Return labels, bulk actions and export, resolution preview |
| F18.13 Invoices & credit notes | PDF of internal invoices, uploading an invoice, invoice editor |

### F19 Campaigns and automations: partly built

| Slice | Still missing |
|---|---|
| F19.5 Segment grammar & evaluator | Static audiences, CSV, export |
| F19.10 Visual email builder | MJML, sections, themes, the remaining blocks |
| F19.11 Send pipeline & tracking | SMS short links, failover to a second provider |
| F19.13 Journey model & validation | Node types of the later slices (holdout, A/B, split, wait for event) |
| F19.14 Journey executor core | Migrating running enrollments to a new version |
| F19.15 Journey action nodes | Email, discount code and check steps are built; the other actions |
| F19.18 Journey canvas UI | Version history, statistics on the canvas |
| F19.19 Broadcasts | Time-zone sending, throttling, A/B test, test send, choice of sender |
| F19.20 Attribution & analytics | Goals, holdout lift, analytics operations and dashboards |
| F19.21 Recipes framework + R1–R8 | Four ready-made automations are built; the other recipes, email texts in the setup form |

### F20 Loyalty and referrals: partly built

| Slice | Still missing |
|---|---|
| F20.3 Purchase earning & reversal | Guest claim (points for orders placed as a guest), first-order rule |
| F20.4 Earn rules engine | Birthday, anniversary and custom event points; caps, segments and category selectors on purchase rules |
| F20.6 Tiers | Tier translations and icon |
| F20.7 Tier benefits integrations | Early access (needs F06/F07), birthday gift; the promotions page does not yet mark the free shipping promotion of a tier as managed by Loyalty (signup bonus and free shipping per tier are built) |
| F20.8 Rewards catalog & account redemption | Rewards applied in the checkout |
| F20.11 Referral core | Vanity codes, email invites, codes list and voucher rewards in the dashboard |
| F20.12 Referral fraud & review | Scoring, review queue, approve and reject are built; F19 identity signals, payment fingerprints |
| F20.13 Reporting | Member revenue and repeat rate, charts, CSV export |
| F20.14 Import/export & MCP composites | Import and export (needs F23), bulk points adjustment |
| F20.15 Setup wizard & member UI | Bulk actions and export in the members list |

### F21 Content, navigation, SEO: partly built

| Slice | Still missing |
|---|---|
| F21.3 Pages core | Attribute values of pages, preview tokens |
| F21.6 Route resolution & auto redirects | Redirects on delete for categories, collections, brands and pages (products are done), URL pattern change job, edge export |
| F21.9 Sitemaps & robots | Settings per channel in the dashboard |
| F21.10 SEO audit | Nightly run, export, products and menus, checks per channel and language |
| F21.11 Storefront content APIs | Filters by attribute values |
| F21.12 Dashboard: content models & pages | Attribute editors on pages, translation mode |

### F22 Search and analytics: partly built

| Slice | Still missing |
|---|---|
| F22.6 Facets | Hierarchical category facet |
| F22.8 Synonyms, stop words, typo, zero results, suggestions | Popular queries as "did you mean" candidates |
| F22.10 Query log & search analytics | Click and order attribution, Browse tab, query detail, erasure on customer deletion |
| F22.13 Analytics foundation: ledger & order facts | Order facts, exchange rates, refunds |
| F22.14 Daily rollups & jobs | Daily sales and customer totals |

### F24 Integrations: partly built

| Slice | Still missing |
|---|---|
| F24.10 Storefront address ops & address adapters | Address autocomplete, Google Address Validation |
| F24.12 P0 shipping connectors (BiH) | Tested against a fake API only; the carriers' API documentation is awaited |

### F26 Dashboard languages: partly built

| Slice | Still missing |
|---|---|
| F26.5 User & org language settings | Organization language in the dashboard, staff emails in the recipient's language |
| F26.8 Storefront messages | Overrides per environment with their screen, cloning |
| F26.11 Launch translations | Bs, hr and sr are done; the other launch languages |

### F30 Hosted checkout: partly built

| Slice | Still missing |
|---|---|
| F30.2 Hosts, keys & readiness | Custom and platform subdomains (needs F02.19) |
| F30.6 Codes, tenders & summary | Choosing among gifts, gift message |
| F30.12 Hardening & compliance | Accessibility checks and performance budget in CI, script inventory |

## 3. Not started

### F01 Staff sign-in and accounts: not started

- F01.4 Social OAuth
- F01.9 SSO connections & domains
- F01.10 SSO enforcement, break-glass & JIT
- F01.11 SCIM 2.0
- F01.12 Support access & impersonation
- F01.13 Account deletion & lifecycle sweepers
- F01.14 Entitlement downgrade handling

### F02 Organizations, stores, environments, roles: not started

- F02.12 Audit streaming
- F02.14 Environment lifecycle
- F02.15 Snapshots & restore
- F02.16 Reset
- F02.17 Clone
- F02.18 Configuration promotion
- F02.19 Custom domains
- F02.20 Versions & upgrades
- F02.21 MCP & polish
- F02.22 Store role templates (v1.1)

### F03 Platform billing: not started

- F03.1 Catalog & entitlement engine
- F03.2 Billing account & VAT
- F03.3 Provider adapter & payment methods
- F03.4 Subscriptions core
- F03.5 Usage ingestion & aggregation
- F03.6 Meter producers wiring
- F03.7 Invoicing engine
- F03.8 Collection & dunning
- F03.9 Quota enforcement & alerts
- F03.10 Credits, credit notes & contracts
- F03.11 Cancellation, High Tide & lifecycle
- F03.12 UI: Overview, Plans, Change-plan modal, Cancel flow, banners
- F03.13 UI: Usage, Quotas, Alerts
- F03.14 UI: Invoices, Payment methods, Billing details
- F03.15 Reconciliation & platform admin console

### F04 Developer platform: not started

- F04.12 OAuth 2.1 AS core
- F04.13 DCR & CIMD
- F04.18 MCP resources, prompts, org endpoint
- F04.20 Apps core
- F04.21 App extensions & bridge
- F04.22 App health & problems
- F04.24 Store dashboard developer UI
- F04.25 Org dashboard developer UI

### F05 Store settings, channels, translations: not started

- F05.11 Translation jobs & glossary
- F05.12 XLIFF/CSV exchange

### F06 Attributes and product types: not started

- F06.13 MCP & AI tools
- F06.14 Storefront preview & product-type filter (v1.1)

### F07 Products and variants: not started

- F07.16 AI content & MCP composites
- F07.18 Search document & integrations

### F09 Media: not started

- F09.9 Video & audio pipeline
- F09.10 3D, spin & document pipelines
- F09.11 Metering, quotas & licensing
- F09.12 AI & app extension points

### F11 Recommendations, bundles, upsell: not started

- F11.9 Tracking & attribution
- F11.10 AI: embeddings & similarity
- F11.11 AI: LLM complements & category map
- F11.17 Post-purchase one-click upsell

### F12 Taxes and price lists: not started

- F12.6 Tax app extension point
- F12.12 Tax reports contract

### F13 Discounts, gift cards, store credit: not started

- F13.15 Stats
- F13.20 Sync extension points & MCP composites

### F14 Customers, wishlists, reviews: not started

- F14.9 Duplicates & merge
- F14.10 GDPR
- F14.16 Customer types
- F14.15 MCP composite tools & dashboard widgets

### F15 Cart and checkout: not started

- F15.11 Express checkout
- F15.14 Dashboard

### F16 Payments: not started

- F16.8 Saved methods & off-session
- F16.9 Disputes
- F16.12 Additional connectors
- F16.13 Reconciliation v1 & MCP composite

### F17 Shipping and delivery: not started

- F17.12 Local delivery
- F17.13 Reference adapters

### F19 Campaigns and automations: not started

- F19.2 Tracking ingestion
- F19.3 Domain projection & person timeline
- F19.4 Computed traits
- F19.6 Segment membership engine
- F19.16 Advanced timing & triggers
- F19.17 Test & simulate
- F19.22 Recipes R9–R23
- F19.23 In-app, push, WhatsApp & Viber channels
- F19.24 MCP composite tools & merge
- F19.26 Auto-capture & enrichment
- F19.27 Tracking health
- F19.28 Storefront analytics SDK
- F19.25 Channel languages & template variables (v1.1)
- F19.29 Campaign core & links
- F19.30 Campaigns area & UTM inheritance
- F19.31 Calendar & launch check
- F19.32 Campaign results
- F19.33 Campaign MCP composites

### F22 Search and analytics: not started

- F22.9 Popularity & personalization
- F22.11 Admin index & command palette
- F22.12 External engine adapters
- F22.15 Sessions & funnel
- F22.16 Inventory analytics
- F22.17 Analytics query engine & MCP
- F22.18 Standard reports & viewer
- F22.19 Report builder & saved reports
- F22.20 Scheduled reports
- F22.21 Overview, live view & widgets
- F22.22 Finance reports
- F22.23 Attribution reports
- F22.24 External analytics forwarding
- F22.26 Event analytics store & sessions
- F22.27 Traffic sources & behaviour reports
- F22.28 Multi-touch attribution (v1.1)
- F22.29 Paths & customer habits (v1.1)
- F22.30 Warehouse export (v1.1)
- F22.31 Insights (v1.1)
- F22.32 Session replay link-out (v1.1)

### F23 Import, export, bulk operations: not started

- F23.1 Import framework core
- F23.2 Bulk operation framework
- F23.3 Import commit via bulk ops
- F23.4 Products importer & exporter
- F23.5 Catalog structure importers
- F23.6 Commerce importers
- F23.7 Export engine
- F23.8 Scheduled exports
- F23.9 Bulk operation catalog — catalog ops
- F23.10 Bulk operation catalog — other ops
- F23.11 Migration adapters
- F23.12 Dashboard: job center, import wizard, export dialog
- F23.13 Dashboard: bulk dialogs, schedules, migration wizard
- F23.14 MCP composites

### F24 Integrations: not started

- F24.3 OAuth connector auth
- F24.5 Inbound webhooks
- F24.6 Sync engine
- F24.7 Mappings
- F24.8 App-based connectors
- F24.9 Feed engine
- F24.14 P0 fiscalization (BiH)
- F24.15 P0 feed connector
- F24.16 Environment clone & lifecycle hooks
- F24.17 P1 connectors
- F24.18 Contract test kit

### F25 Dashboard shell: not started

- F25.9 Notification inbox & router
- F25.10 Home & layouts
- F25.11 Setup guide
- F25.13 Job tracker & toasts
- F25.14 Activity feed
- F25.15 App extension mounts
- F25.16 AI assistant panel
- F25.17 Responsive & mobile flows
- F25.18 Accessibility & i18n hardening

### F26 Dashboard languages: not started

- F26.6 Translation management console
- F26.7 Organization terminology overrides
- F26.9 Apps & connectors localization
- F26.10 RTL & expansion hardening

### F27 Storefront layouts: not started

- F27.8 Dashboard: storefronts
- F27.9 Dashboard: layout form editor
- F27.10 Reference index & "used in"
- F27.11 Visual editor
- F27.12 Scheduling & section visibility
- F27.13 Shared sections & saved presets
- F27.14 Promotion & import/export
- F27.15 Definition migrations

### F30 Hosted checkout: not started

- F30.10 Express wallets
