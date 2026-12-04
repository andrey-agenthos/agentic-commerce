# Headless Commerce Platform — Product Specification

**Status:** Draft v0.2 for review (≈ 53 000 lines, 28 modules, 473 build slices) · **Date:** 2026-12-02 · **Reference product:** Saleor / Saleor Cloud (feature parity baseline), customer.io (automation baseline), Shopify/commercetools (gap check)

---

## 1. What we are building

A multi-tenant, **API-first (headless)** commerce platform. Merchants never get a storefront theme from us; they get:

1. **Organization dashboard** — manage organizations, stores, environments, members, roles & permissions, SSO, billing & usage, organization-level API keys, audit log.
2. **Store dashboard** — full back-office for one store environment: catalog (products, variants, attributes, categories, collections, brands), media library, inventory, pricing & taxes, discounts, gift cards, customers, checkouts, orders, fulfillment, returns, shipping, payments, cross-sell/upsell & bundles, marketing campaigns (campaigns, automations, broadcasts, calendar), automation & messaging, loyalty, content & storefront layouts, search, analytics, imports/exports, integrations, developer settings.
3. **APIs from day one** — Admin API, Storefront API, Webhooks, and an **MCP server enabled by default** for every environment so AI agents can operate the store with the same permissions model as humans.

```
Organization ──< Store ──< Environment (production | staging | development | sandbox)
                                 └── channels, catalog, inventory, customers, checkouts, orders,
                                     discounts, automations, loyalty, content, integrations …
```

## 2. How to read this spec

| File | Purpose |
|---|---|
| `01-conventions.md` | **Normative** global rules: tenancy, IDs, money & rounding, pricing pipeline, inventory contract, events, API style, RBAC model, translations, SEO block, the template every feature doc follows |
| `02-entity-registry.md` | **Normative** list of every table, its owning feature, API ID prefix, fixed cross-module FKs, core event catalog, permission resources |
| `03-cross-module-contracts.md` | **Normative** platform service interfaces every module implements (S-xx), contracts between modules (C-xx), and review decisions (R-xx). It wins over a feature doc when they conflict |
| `04-tech-stack.md` | **Normative** technology choices (frontend, API style, data, async, auth, infra) and open stack decisions TS-xx |
| `05-frontend-conventions.md` | **Normative** React coding rules (FE-xx): feature folder layout, kinds of hooks, effects, state ownership, forms, testing, and the ESLint preset that enforces them |
| `06-auth-and-tenancy.md` | **Normative** implementation rules for tenant isolation (database roles, RLS policies, the scoped transaction: TN-xx) and for auth (Better Auth wiring, staff and shopper sessions, table mapping: AU-xx). Amends F01 and F14; open decisions AT-xx |
| `features/F01…F27`, `F30` | One document per feature module (data model to column level, rules, state machines, API ops, events, permissions, dashboard UI, acceptance criteria, build slices) |
| `90-gaps-and-open-questions.md` | Things the brief did not mention that we consider critical, decisions taken on your behalf, open questions for review |
| `91-delivery-plan.md` | Build phases, dependency graph, which slices can be developed in parallel by agents |
| `design/admin-ui/` | Dashboard design language (shadcn/ui + Radix, monochrome, glow for selection), tokens, product list mockups (F25 list page pattern, F07) |
| `_research/feature-checklist.md` | Research notes: Saleor / Saleor Cloud / customer.io feature inventory used for coverage checks |
| `_research/better-auth-tenancy-spike/` | Runnable test behind 06: Better Auth inside a tenant transaction with Postgres RLS, one shopper pool per environment |

## 3. Feature modules

| # | Module | Dashboard | Layer |
|---|---|---|---|
| [F01](features/F01-identity-auth.md) | Identity & Authentication | Org | 0 Platform core |
| [F02](features/F02-organizations-rbac.md) | Organizations, Stores, Environments, Members, RBAC, Audit | Org | 0 |
| [F03](features/F03-billing-usage.md) | Billing, Plans, Usage & Quotas | Org | 0 |
| [F04](features/F04-developer-platform.md) | Developer Platform: API keys, APIs, MCP, Webhooks, Apps, Event bus | Org + Store | 0 |
| [F05](features/F05-store-settings-channels.md) | Store Settings, Channels, Locales & Translations | Store | 1 Foundation |
| [F26](features/F26-ui-localization.md) | **UI Localization**: multi-language dashboards, message catalogs, formatting, terminology overrides, translation management | Org + Store + Platform console | 0 Platform core |
| [F25](features/F25-dashboard-shells.md) | Dashboard shells, navigation, home, global UX | Org + Store | 1 |
| [F09](features/F09-media-assets.md) | Media & Digital Asset Management | Store | 1 |
| [F06](features/F06-attributes-product-types.md) | Attributes & Product Types | Store | 2 Catalog |
| [F07](features/F07-products-variants.md) | Products & Variants | Store | 2 |
| [F08](features/F08-categories-collections.md) | Categories, Collections, Brands & Tags | Store | 2 |
| [F10](features/F10-inventory-warehouses.md) | Inventory & Warehouses | Store | 2 |
| [F12](features/F12-taxes-price-lists.md) | Taxes & Price Lists | Store | 2 |
| [F27](features/F27-storefront-layouts.md) | **Storefront Layouts**: developer-defined sections and templates, merchant-arranged content (core is MVP) | Store | 2 |
| [F14](features/F14-customers-reviews.md) | Customers, Accounts, Wishlists & Reviews | Store | 3 Commerce |
| [F13](features/F13-discounts-giftcards.md) | Promotions, Vouchers/Coupons, Gift Cards, Store Credit | Store | 3 |
| [F16](features/F16-payments.md) | Payments | Store | 3 |
| [F17](features/F17-shipping-delivery.md) | Shipping & Delivery | Store | 3 |
| [F15](features/F15-cart-checkout.md) | Cart & Checkout (pricing pipeline) | Store | 4 Transactions |
| [F18](features/F18-orders-fulfillment-returns.md) | Orders, Fulfillment, Returns & Refunds | Store | 4 |
| [F30](features/F30-hosted-checkout.md) | **Hosted Checkout**: checkout page we host on the merchant's checkout domain for sites without their own checkout (v1.1; F28/F29 reserved for 90 §B1–B2) | Store | 4 |
| [F11](features/F11-crosssell-upsell-bundles.md) | Cross-sell, Upsell, Bundles & Recommendations | Store | 5 Growth |
| [F19](features/F19-campaigns-automation.md) | **Campaigns**: campaign hub, automations, broadcasts, customer data & messaging | Store | 5 |
| [F20](features/F20-loyalty-referrals.md) | Loyalty, Rewards & Referrals | Store | 5 |
| [F21](features/F21-content-navigation-seo.md) | Content models, Pages, Menus, Redirects, Sitemaps | Store | 6 Ops |
| [F22](features/F22-search-analytics.md) | Search, Analytics & Reporting | Store | 6 |
| [F23](features/F23-import-export-bulk.md) | Import, Export & Bulk Operations | Store | 6 |
| [F24](features/F24-integrations.md) | Integrations Framework & Connector Catalog | Store | 6 |

### 3.1 Domain groups

Modules stay the unit of ownership and build slices; the dashboard and this table group them by domain.

| Domain | Modules |
|---|---|
| **Marketing & campaigns** (dashboard section *Marketing*, R-27) | F19 Campaigns (campaign hub, automations, broadcasts, calendar; segments, templates, consent & tracking), F13 promotions, vouchers, gift cards, store credit, F20 loyalty & referrals, F11 merchandising & recommendations, F21 SEO (redirects, audit, settings, AI discoverability), F22 marketing & traffic reports |
| Content & storefront | F21 pages, page types, menus, sitemaps; F27 storefront layouts |
| Catalog | F06, F07, F08, F09, F10, F12 |
| Selling & operations | F14, F15, F16, F17, F18, F30, F23, F24 |
| Platform | F01, F02, F03, F04, F05, F25, F26 |

## 4. Design principles

1. **Headless & API-first.** Every dashboard action is an Admin API operation; the dashboard has no private endpoints. Every Admin operation is an MCP tool.
2. **Environment isolation.** Test safely in staging/sandbox; clone configuration between environments.
3. **Channel-aware everything.** Prices, availability, shipping, payments, taxes, promotions and permissions can differ per channel (e.g. `PL – PLN`, `DE – EUR`, `US – USD`, `B2B – EUR`).
4. **Price lives on variants.** Products are containers (content, attributes, media, SEO); every product has ≥ 1 variant; the variant × channel listing holds the price.
5. **Typed, schema-driven catalog.** Product types define which attributes (of 14 input types) apply at product and variant level; the dashboard renders the right editor per type.
6. **Events everywhere.** Every state change emits a domain event used by webhooks, automations, search, analytics, loyalty and recommendations.
7. **Immutable money history.** Orders snapshot everything; payments, stock, loyalty points, gift cards and store credit are ledgers.
8. **Merchant-safe automation.** Journeys are versioned, testable in sandbox, frequency-capped, consent-aware and measured by attributed revenue.
9. **Multi-language by design.** Every platform text (both dashboards, emails to staff, errors, labels) is a translatable message; UI language, formatting locale and merchant content locales are independent (01 §17, F26).
