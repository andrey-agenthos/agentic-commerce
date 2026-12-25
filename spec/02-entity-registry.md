# 02 — Entity Registry, Ownership, Core Events & Permission Resources

> Amended in spec review (2026-12-02): §6 lists tables and prefixes added by the feature docs; 03-cross-module-contracts lists cross-module contracts and decisions.

> **Normative.** Every table in the platform is listed here with its **owning feature spec** and **API ID prefix**. Only the owner defines the table's columns; other specs reference it (`FK → table.id`) and may only *propose* columns in their "Open questions". Key cross-module FKs are fixed here so specs written in parallel agree.
>
> Legend: **G** = global (platform), **O** = organization-scoped (`organization_id`), **E** = environment-scoped (`environment_id`, see 01 §1).

---

## 1. Feature modules

| ID | Module | Doc |
|---|---|---|
| F01 | Identity & Authentication (platform users) | `features/F01-identity-auth.md` |
| F02 | Organizations, Stores, Environments, Members & RBAC, Audit | `features/F02-organizations-rbac.md` |
| F03 | Billing, Plans, Usage & Quotas | `features/F03-billing-usage.md` |
| F04 | Developer Platform: API keys, Admin/Storefront API, MCP, Webhooks, Apps, Event bus | `features/F04-developer-platform.md` |
| F05 | Store Settings, Channels, Locales & Translations, Reference data | `features/F05-store-settings-channels.md` |
| F06 | Attributes & Product Types | `features/F06-attributes-product-types.md` |
| F07 | Products & Variants (incl. channel pricing, SEO, digital & gift-card products) | `features/F07-products-variants.md` |
| F08 | Categories, Collections, Brands & Tags | `features/F08-categories-collections.md` |
| F09 | Media & Digital Asset Management (images, video, 3D, documents) | `features/F09-media-assets.md` |
| F10 | Inventory & Warehouses | `features/F10-inventory-warehouses.md` |
| F11 | Cross-sell, Upsell, Bundles & Recommendations | `features/F11-crosssell-upsell-bundles.md` |
| F12 | Taxes & Price Lists | `features/F12-taxes-price-lists.md` |
| F13 | Discounts: Promotions, Vouchers/Coupons, Gift Cards, Store Credit | `features/F13-discounts-giftcards.md` |
| F14 | Customers, Accounts, Wishlists & Reviews | `features/F14-customers-reviews.md` |
| F15 | Cart & Checkout (incl. price calculation pipeline) | `features/F15-cart-checkout.md` |
| F16 | Payments | `features/F16-payments.md` |
| F17 | Shipping & Delivery | `features/F17-shipping-delivery.md` |
| F18 | Orders, Fulfillment, Returns & Refunds | `features/F18-orders-fulfillment-returns.md` |
| F19 | Campaigns: campaign hub, automations, broadcasts, customer data & messaging (customer.io-style) | `features/F19-campaigns-automation.md` |
| F20 | Loyalty, Rewards & Referrals | `features/F20-loyalty-referrals.md` |
| F21 | Content: Page Types, Pages, Menus, SEO redirects & sitemaps | `features/F21-content-navigation-seo.md` |
| F22 | Search, Analytics & Reporting | `features/F22-search-analytics.md` |
| F23 | Import, Export & Bulk Operations | `features/F23-import-export-bulk.md` |
| F24 | Integrations Framework & Connector Catalog | `features/F24-integrations.md` |
| F25 | Dashboard Shells: Organization & Store dashboard IA, Home, Global UX | `features/F25-dashboard-shells.md` |
| F26 | UI Localization: UI languages, message catalogs, formatting, overrides, translation management (core, Layer 0) | `features/F26-ui-localization.md` |
| F27 | Storefront Layouts: developer-defined sections & templates, merchant-arranged layouts, Storefront layout API & SDK | `features/F27-storefront-layouts.md` |
| F30 | Hosted Checkout: checkout page we host on the merchant's checkout domain, handoff, cart permalinks, branding (v1.1; F28/F29 reserved, 90 §B1–B2) | `features/F30-hosted-checkout.md` |

### 1.1 Dependency layers (build order)

```
Layer 0 (platform core):     F01 → F02 → F04(core: keys, event bus, API skeleton) ; F03 (parallel after F02)
Layer 1 (store foundation):  F05 → F25(shell) ; F09 (parallel)
Layer 2 (catalog):           F06 → F07 → F08 ; F10 (after F07) ; F12 (after F05/F07) ; F27 core (after F05, F07/F08 read APIs, F09; must land before MVP, 03 R-26)
Layer 3 (commerce):          F14 ; F17 (after F10) ; F13 (after F07/F08/F14) ; F16 (after F05)
Layer 4 (transactions):      F15 (after F10,F12,F13,F16,F17) → F18 ; F30 hosted checkout (after F15, F16, F18, F14 auth, F02 domains; v1.1, 03 R-28)
Layer 5 (growth):            F11 (after F07,F08,F13,F18) ; F19 (after F14,F15,F18) ; F20 (after F13,F18,F19)
Layer 6 (ops):               F21 (after F06) ; F22 ; F23 ; F24 (connectors after their host module)
```

---

## 2. Table registry

### F01 — Identity & Authentication
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `user_account` | G | `usr` | Platform (dashboard) user. NOT shoppers. email unique (citext). |
| `user_identity` | G | `uid` | Sign-in methods → `user_account`: federated identities (google, github, microsoft, saml, oidc) and one `credential` row holding the password hash (06 §5.3) |
| `user_session` | G | `ses` | Dashboard sessions, server-side, one opaque token each (06 §5) → `user_account` |
| `user_mfa_factor` | G | `mfa` | TOTP / WebAuthn passkeys / SMS(backup) → `user_account` |
| `user_recovery_code` | G | — | Hashed MFA recovery codes |
| `user_token` | G | — | One-time tokens: email verification, password reset, magic link, email change |
| `sso_connection` | O | `sso` | SAML/OIDC IdP config per org (+ SCIM provisioning token) |
| `sso_domain` | O | `sdm` | Verified email domains for an org (DNS TXT) → `sso_connection` |
| `security_event` | G | — | Login success/failure, MFA changes, suspicious activity |

### F02 — Organizations, Stores, Environments, RBAC, Audit
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `organization` | G | `org` | Tenant root. |
| `organization_member` | O | `mem` | `user_account` ↔ `organization` (status: active, suspended) |
| `invitation` | O | `inv` | Pending invites (email, roles, scope, expires) |
| `permission` | G | — | Static permission catalog (code PK, resource, action, scope org/env, description, module) |
| `role` | O | `rol` | Org- or store-level role; `is_system` roles seeded per org |
| `role_permission` | O | — | `role` ↔ `permission.code` |
| `role_assignment` | O | `ras` | `organization_member` ↔ `role` with scope: org-wide / store_id / environment_id; optional `channel_ids uuid[]` restriction |
| `store` | O | `str` | Brand/business; `organization_id` |
| `environment` | O | `env` | Isolated commerce data set; `store_id`, `type`, `region`, `status` |
| `environment_domain` | O | `edm` | Custom API / storefront / checkout domains per environment |
| `environment_operation` | O | `eop` | Long-running env ops: clone, reset, restore, delete, upgrade |
| `audit_log_entry` | O | `aud` | Every admin mutation (org- and env-level; partitioned) |
| `audit_log_export` | O | `aex` | One asynchronous audit export request (F02.11) |

### F03 — Billing, Plans, Usage
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `plan` | G | `pln` | Plan catalog (Free, Starter, Growth, Scale, Enterprise) |
| `plan_price` | G | `ppr` | Price per interval/currency |
| `plan_entitlement` | G | — | Feature flags & limits per plan (key, limit) |
| `billing_account` | O | `bac` | 1:1 org; billing email, address, VAT ID, PSP customer id |
| `billing_payment_method` | O | `bpm` | Tokenized cards / SEPA for the platform subscription |
| `subscription` | O | `sub` | Org's plan subscription (status, period, trial) |
| `subscription_item` | O | `sbi` | Base fee, add-ons, metered items |
| `usage_meter` | G | `umt` | Metered dimension (orders, GMV, API calls, emails, SMS, storage GB, environments, staff seats, MCP calls) |
| `usage_record` | O | — | Aggregated usage per meter/period/environment (partitioned) |
| `entitlement_override` | O | — | Enterprise custom limits |
| `billing_invoice` | O | `bin` | Platform invoices to the org (NOT shop invoices) |
| `billing_invoice_line` | O | — | |
| `credit_grant` | O | `crg` | Promotional / prepaid credits |

### F04 — Developer Platform
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `api_key` | O/E | `key` | Org-level admin keys (environment_id NULL) and environment keys: `secret` (admin), `publishable` (storefront), `restricted` (custom permission subset) |
| `personal_access_token` | G | `pat` | User-bound tokens for CLI/MCP clients; inherit user permissions, optionally narrowed |
| `oauth_client` | G/O | `oac` | OAuth 2.1 clients (MCP clients via dynamic client registration, third-party apps) |
| `oauth_grant` | G | — | Authorization codes / consent records (user, client, scopes, org/env) |
| `oauth_token` | G | — | Access/refresh tokens (hashed) |
| `app` | E | `app` | Installed app (manifest, permissions, status); custom or marketplace |
| `app_token` | E | — | App auth tokens (hashed) |
| `app_extension` | E | `apx` | Dashboard mount points (iframe/widget) declared by apps |
| `webhook_endpoint` | E | `whe` | Target URL, secret, active, event subscriptions, sync/async, payload query/filter |
| `webhook_subscription` | E | — | `webhook_endpoint` ↔ event type (+ filter expression) |
| `webhook_delivery` | E | `whd` | One delivery of one event to one endpoint (status, attempts) — partitioned |
| `webhook_delivery_attempt` | E | — | Request/response per attempt |
| `domain_event` | E | `evt` | Transactional outbox / event log (see 01 §9) — partitioned |
| `organization_event` | O | `evt` | Outbox for organization-level events (F02 OQ-F02-10): same envelope as `domain_event`, `organization_id` only |
| `organization_event_subject_counter` | O | — | Per-subject `subject_sequence` counter for `organization_event` |
| `idempotency_record` | E | — | Idempotency keys (24 h) |
| `mcp_session` | E | `mcs` | MCP connection sessions (client, user/key, tools used) |
| `mcp_tool_call` | E | — | Log of MCP tool invocations (audit + usage) — partitioned |

### F05 — Store Settings, Channels, Locales, Reference data
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `store_settings` | E | — | 1:1 environment: store name, legal entity, address, contact email, timezone, units, default locale/country, number formats, branding (logo asset), legal pages |
| `channel` | E | `chn` | Sales context: name, slug, currency, default_country, status, default locale, storefront URL |
| `channel_country` | E | — | Countries a channel sells to (drives address validation & shipping zone eligibility) |
| `channel_locale` | E | — | Locales enabled for a channel |
| `environment_locale` | E | — | Locales enabled in environment (default flag) |
| `translation_job` | E | `trj` | Machine/agency translation jobs (entities, locales, status) |
| `country` | G | — | ISO countries, address format, EU membership, currency, phone prefix |
| `country_subdivision` | G | — | ISO 3166-2 |
| `currency` | G | — | ISO 4217, decimals, symbol |
| `exchange_rate` | E | — | Optional rates (manual or provider) used for channel price derivation (F12) and reporting |
| `staff_notification_preference` | E | — | Per user per env: which internal alerts (new order, low stock…) to receive and how |

### F06 — Attributes & Product Types
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `attribute` | E | `atr` | Definition: `input_type`, `entity_type` (for references), unit, flags (required, filterable, visible, …), `attribute_type` (product_type / page_type) |
| `attribute_translation` | E | — | |
| `attribute_value` | E | `atv` | Predefined choices (dropdown/multiselect/swatch) AND stored typed values for free-form inputs (text, numeric, rich text, date, boolean, file, reference) |
| `attribute_value_translation` | E | — | |
| `attribute_group` | E | `atg` | Dashboard grouping/sections of attributes (e.g. "Fabric & Care") |
| `product_type` | E | `pty` | `kind` (standard, gift_card, bundle, digital, service), `has_variants`, `is_shipping_required`, `tax_class_id → tax_class.id` (F12), default weight |
| `product_type_attribute` | E | — | Product-level attributes assigned to type (sort, group, required override) |
| `product_type_variant_attribute` | E | — | Variant-level attributes (sort, `is_variant_selection`) |
| `product_attribute_value` | E | — | `product` × `attribute` × `attribute_value` (sort for multi) |
| `variant_attribute_value` | E | — | `product_variant` × `attribute` × `attribute_value` |
| `page_attribute_value` | E | — | `page` (F21) × `attribute` × `attribute_value` |

> `page_type` and `page_type_attribute` are owned by **F21** but follow the F06 assignment model.

### F07 — Products & Variants
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `product` | E | `prd` | `product_type_id`, `primary_category_id → category.id`, `brand_id → brand.id` (F08), name [T], description [T], SEO block, status (draft/active/archived), `tax_class_id` override, rating summary cache |
| `product_translation` | E | — | |
| `product_variant` | E | `var` | `product_id`, SKU (unique per env), GTIN/EAN/MPN, name [T], weight/dimensions, `track_inventory`, preorder settings, quantity limits, sort |
| `product_variant_translation` | E | — | |
| `product_channel_listing` | E | `pcl` | Product × channel: published, published_at, available_for_purchase_at, visible_in_listings, discounted_price_min/max cache |
| `variant_channel_listing` | E | `vcl` | Variant × channel: **price_amount**, compare_at_amount, cost_amount, currency, prior_price (Omnibus), preorder quantity threshold |
| `variant_price_history` | E | — | Price change ledger per variant/channel (EU Omnibus "lowest price in last 30 days", price-drop triggers) |
| `product_media` | E | `pmd` | Product ↔ `asset` (F09): sort, alt override [T], role (gallery, thumbnail, hero, swatch, size_chart, video, model_3d) |
| `variant_media` | E | — | `product_variant` ↔ `product_media` |
| `digital_content` | E | `dgc` | Downloadable file for digital variants (asset, max downloads, url validity) |
| `digital_download_link` | E | `dlk` | Per-order-line download URL tokens |

### F08 — Categories, Collections, Brands & Tags
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `category` | E | `cat` | Tree (`parent_id`, materialized `path`, `depth`), name/description [T], SEO, background asset, attributes for faceting defaults |
| `category_translation` | E | — | |
| `product_category` | E | — | Additional (secondary) category memberships; `product.primary_category_id` is the canonical one |
| `collection` | E | `col` | `kind` manual / smart (rule-based), SEO, image, sort strategy |
| `collection_translation` | E | — | |
| `collection_rule` | E | — | Smart collection conditions (field, operator, value) + match all/any |
| `collection_product` | E | — | Membership (manual or materialized from rules), sort position |
| `collection_channel_listing` | E | — | Collection × channel publish |
| `brand` | E | `brd` | Brand/manufacturer: name [T], logo asset, description [T], SEO |
| `brand_translation` | E | — | |
| `tag` | E | `tag` | Free-form internal/storefront tags |
| `product_tag` | E | — | |

### F09 — Media & Digital Asset Management
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `asset` | E | `ast` | Any file: `kind` (image, video, external_video, audio, document, model_3d, spin_360, other), storage key, mime, bytes, checksum, width/height, duration, focal point, alt [T], title [T], status, source, `folder_id` |
| `asset_translation` | E | — | |
| `asset_folder` | E | `fld` | Folder tree |
| `asset_rendition` | E | — | Derived files: image sizes/formats, video HLS/DASH ladders, posters, 3D USDZ/GLB conversions |
| `asset_tag` | E | — | |
| `asset_usage` | E | — | Reverse index: which entity/field references the asset (blocks hard delete) |
| `upload_session` | E | `upl` | Resumable/multipart upload sessions & URL imports |
| `image_transform_preset` | E | `itp` | Named transforms (e.g. `thumb_300`, `pdp_zoom`) |

### F10 — Inventory & Warehouses
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `warehouse` | E | `wh` | Address, email, `is_private`, click-and-collect option, pickup instructions, opening hours |
| `channel_warehouse` | E | — | Channel ↔ warehouse with `sort` (allocation priority) |
| `channel_inventory_settings` | E | — | 1:1 channel: allocation strategy, allocate_on, reservations, backorder policy |
| `stock` | E | `stk` | Variant × warehouse quantities (on_hand, allocated, reserved), bin location, reorder point |
| `stock_reservation` | E | — | `checkout_line_id` (F15) × `stock_id`, qty, expires_at |
| `stock_allocation` | E | — | `order_line_id` (F18) × `stock_id`, qty |
| `stock_movement` | E | `smv` | Ledger of every quantity change (reason, reference) — partitioned |
| `stock_transfer` | E | `stt` | Inter-warehouse transfer header |
| `stock_transfer_line` | E | — | |
| `inventory_adjustment_reason` | E | `iar` | Configurable reason codes |
| `stock_notification_request` | E | `snr` | "Notify me when back in stock" (customer or email × variant × channel) |

### F11 — Cross-sell, Upsell, Bundles, Recommendations
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `product_relation` | E | `rel` | Directed edge product/variant → product/variant with `relation_type` (cross_sell, upsell, complementary, accessory, alternative, replacement, frequently_bought_together, add_on, spare_part), `origin` (manual, rule, algorithm, ai), score, sort, status (active, suggested, rejected) |
| `relation_rule` | E | `rlr` | Rule generating relations (source selector → target selector, attribute matching, limits) |
| `relation_rule_run` | E | `mjr` | Execution log of rule materialization, generalized to every F11 job (F11 §5.3); `mjr` is the public id of `merchandising_job.*` |
| `copurchase_stat` | E | — | Pair statistics from orders and sessions (support, confidence, lift, window; `signal`, `level`, classification; F11 §5.4) |
| `copurchase_order` | E | — | Working store of co-purchase mining: order lines and corrections from F18 events, customer as a hash (F11.6) |
| `product_repurchase` | E | — | Median days between two purchases of a product by one customer, for `buy_again` (F11.16) |
| `product_embedding` | E | — | Vector embeddings for similarity/complementarity (model, vector) |
| `bundle_component` | E | `bco` | For products of `product_type.kind = bundle`: bundle variant → component variant(s), qty, optional, choice group |
| `bundle_choice_group` | E | `bcg` | "Pick any 2 shirts from collection X" groups for mix-and-match bundles |
| `recommendation_placement` | E | `rcp` | Named slots (pdp_cross_sell, cart_upsell, checkout_addon, post_purchase, email) with strategy chain & filters |
| `recommendation_event` | E | — | Impressions/clicks/add-to-carts/purchases attributed to placements — partitioned |

> **Bundle offers** ("suit + tie ⇒ 5 % off") are promotions of `promotion.type = bundle` owned by **F13**; F11 defines the merchandising UX that creates them from relations and the "complete the look" storefront API.

### F12 — Taxes & Price Lists
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `tax_class` | E | `txc` | e.g. Standard, Reduced, Zero, Books, Food; referenced by `product_type`, `product`, `shipping_method` |
| `tax_class_country_rate` | E | — | Rate per tax class per country (& optional subdivision) |
| `tax_configuration` | E | — | Environment defaults |
| `channel_tax_config` | E | — | 1:1 channel: charge_taxes, `prices_entered_with_tax`, display_gross_prices, strategy (flat_rates / tax_app), `tax_app_id`, per-country exceptions |
| `tax_exemption` | E | `txe` | Customer/group exemptions (certificate, countries, valid dates) |
| `price_list` | E | `prl` | B2B/wholesale/VIP price lists: channel, currency, type (override / percent_adjust), priority, validity |
| `price_list_entry` | E | — | variant × price_list × `min_quantity` (tiered pricing) → price |
| `price_list_assignment` | E | — | price_list ↔ customer_group (F14) / customer |
| `channel_price_rule` | E | `cpr` | Derive channel prices from a base channel (exchange rate, markup %, rounding/psychological endings) |

### F13 — Discounts, Gift cards, Store credit
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `promotion` | E | `prm` | `type` (catalogue, order, bundle, buy_x_get_y, tiered, shipping), status, schedule, priority, combinability, budget, customer eligibility |
| `promotion_translation` | E | — | |
| `promotion_rule` | E | `prr` | Conditions (catalogue predicate, order predicate, bundle groups) + reward |
| `promotion_rule_channel` | E | — | |
| `promotion_bundle_group` | E | `bgr` (nested) | Required item groups for bundle/BXGY rules (selector + min qty) |
| `voucher` | E | `vch` | Code-based discount definition (type, scope, limits, schedule, eligibility) |
| `voucher_code` | E | `vcc` | One or many codes per voucher (bulk-generated, single-use, per-customer unique codes from automations) |
| `voucher_channel_listing` | E | — | Value & min spend per channel |
| `voucher_applicability` | E | — | Products/variants/categories/collections the voucher applies to |
| `voucher_redemption` | E | `vrd` | Usage records (code, customer, order, amount) |
| `gift_card` | E | `gc` | Code, initial/current balance, currency, expiry, status, issued_to, source |
| `gift_card_event` | E | — | Timeline/ledger (issued, used, refunded, resent, expiry changed) |
| `gift_card_tag` | E | — | |
| `store_credit_account` | E | `sca` | Per customer per currency balance |
| `store_credit_transaction` | E | — | Ledger (refund credit, goodwill, order spend, expiry) |

### F14 — Customers, Accounts, Wishlists, Reviews
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `customer` | E | `cus` | Shopper account (email unique per env, citext), names, phone, locale, `default_billing_address_id`, `default_shipping_address_id`, status, `is_guest_profile`, birth date, notes, stats cache (orders count, LTV), B2B `company_name`/`vat_id` |
| `customer_address` | E | `adr` | Address book (Address VO, 01 §5.1) |
| `customer_login` | E | — | Login identity of a registered shopper, 1:1 → `customer`; email unique per env. Guest profiles have none (06 §6.3) |
| `customer_credential` | E | — | Passkeys for storefront auth (passwords live in `customer_identity`, 06 §6.2) |
| `customer_identity` | E | — | Sign-in methods → `customer_login`: social logins (google, apple, facebook, oidc) and one `credential` row holding the password hash |
| `customer_session` | E | `cses` | Storefront sessions, server-side, one opaque token each (06 §6); the prefix names a session in `customer.sessions_list` / `sessions_revoke` |
| `customer_token` | E | — | One-time tokens (email confirm, reset, magic link, OTP) |
| `customer_group` | E | `cgr` | Static or rule-based groups (VIP, Wholesale); used by price lists, promotions, tax exemptions |
| `customer_group_member` | E | — | |
| `customer_event` | E | `cev` | Account timeline (registered, password changed, note added, merged, GDPR export/erase) |
| `customer_note` | E | `cnt` | Staff notes |
| `gdpr_request` | E | `gdr` | Data export / erasure requests and status |
| `wishlist` | E | `wsl` | Customer (or anonymous) wishlist(s); shareable |
| `wishlist_item` | E | — | product/variant, added price (for price-drop alerts) |
| `product_review` | E | `rev` | Rating 1–5, title, body, author, verified-purchase (`order_line_id`), status (pending, published, rejected), locale |
| `review_media` | E | — | → asset |
| `review_reply` | E | — | Merchant replies |
| `review_vote` | E | — | Helpful votes |
| `product_rating_summary` | E | — | Cached per product (avg, count, histogram) |

### F15 — Cart & Checkout
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `checkout` | E | `chk` | Cart+checkout: channel, customer/email, addresses (jsonb snapshots), currency, totals, `price_hash`, `prices_expire_at`, `last_activity_at`, `abandoned_at`, `recovery_token`, status (active, completing, completed, expired); abandonment is the `abandoned_at` flag (03 R-04) |
| `checkout_line` | E | `chl` | variant, qty, unit prices, totals, `is_gift` (free reward), `bundle_parent_line_id`, custom price (draft/admin), metadata |
| `checkout_discount` | E | — | AppliedDiscount rows (01 §6.3) |
| `checkout_delivery` | E | — | Selected delivery method snapshot (shipping method or pickup warehouse, price, ETA, carrier service) |
| `checkout_gift_card` | E | — | Gift cards attached as tender |
| `channel_checkout_settings` | E | — | 1:1 channel: guest checkout, require phone, automatically complete fully paid checkouts, checkout TTL, abandonment threshold, address fields, terms URL |

### F16 — Payments
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `payment_gateway_config` | E | `pgc` | Configured PSP (via F24 connection or app): provider, mode (test/live), capture policy, supported methods |
| `channel_payment_method` | E | — | Channel ↔ gateway/method availability, sort, min/max amount, countries |
| `channel_payment_settings` | E | — | 1:1 channel: default capture (authorize vs charge), mark-as-paid strategy, release-funds-for-expired-checkouts TTL |
| `payment_transaction` | E | `txn` | Linked to `checkout_id` or `order_id`: psp, psp_reference, method details, amounts (authorized/charged/refunded/canceled + pending), currency, available actions |
| `payment_transaction_event` | E | `txv` | Immutable event log: *_request / *_success / *_failure for authorization, charge, refund, cancel; chargeback; info |
| `customer_payment_method` | E | `cpm` | Saved/tokenized methods per customer & gateway (brand, last4, expiry) |
| `payment_dispute` | E | `dsp` | Chargebacks/disputes (amount, reason, evidence due, status) |

### F17 — Shipping & Delivery
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `shipping_zone` | E | `shz` | Named zone: countries, warehouses, channels |
| `shipping_zone_country` | E | — | country (+ optional subdivisions / postal patterns) |
| `shipping_zone_warehouse` | E | — | |
| `shipping_zone_channel` | E | — | |
| `shipping_method` | E | `shm` | Within zone: `rate_type` (flat, price_based, weight_based, table, carrier_calculated, free, external_app), delivery estimate, tax_class, carrier service |
| `shipping_method_translation` | E | — | |
| `shipping_method_channel_listing` | E | — | Price, min/max order value per channel |
| `shipping_method_rate_tier` | E | — | Weight/price/quantity brackets |
| `shipping_method_postal_rule` | E | — | Include/exclude postal code ranges |
| `shipping_method_excluded_product` | E | — | |
| `shipping_package` | E | `pkg` | Box templates (dimensions, tare weight) |
| `carrier_account` | E | `cra` | Carrier connection (→ F24 `integration_connection`), services enabled |
| `shipment_label` | E | `lbl` | Labels purchased for a fulfillment (carrier, tracking, label asset, cost) |
| `shipment_tracking_event` | E | — | Carrier tracking updates (status, location, time) |
| `pickup_point` | E | — | Cached parcel lockers/pickup points (e.g. InPost Paczkomaty) for selection at checkout |

### F18 — Orders, Fulfillment, Returns, Refunds
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `sales_order` | E | `ord` | number, status, channel, customer/email, addresses (jsonb snapshots), currency, totals, charge_status, authorize_status, `origin` (checkout, draft, reissue, import, api), `checkout_id`, `original_order_id`, delivery snapshot, customer note, language |
| `order_line` | E | `orl` | Snapshot of product/variant names, SKU, attributes, quantities (ordered, fulfilled, returned, refunded), unit prices net/gross, undiscounted prices, tax rate/class, `is_gift`, `bundle_parent_line_id` |
| `order_discount` | E | `odi` | AppliedDiscount rows |
| `order_event` | E | `oev` | Timeline (placed, confirmed, payment events, notes, emails sent, edits, fulfillment, returns); notes are addressed by id (`order.update_note`) |
| `order_fulfillment` | E | `ful` | number per order, warehouse, status (pending, approved, fulfilled/shipped, delivered, cancelled, returned), tracking |
| `order_fulfillment_line` | E | — | |
| `order_return` | E | `ret` | RMA: status, reason, resolution (refund, exchange, store credit), return label |
| `order_return_line` | E | `rtl` | (prefix added with F18.11) |
| `return_reason` | E | `rrs` | Configurable reasons (prefix added with F18.11) |
| `order_refund` | E | `rfd` | Granted refund (amount, reason, lines, shipping, status, `transaction_id`) |
| `order_refund_line` | E | — | |
| `order_invoice` | E | `oin` | Invoices/credit notes (number, file asset, external url, status) |
| `channel_order_settings` | E | — | 1:1 channel: auto-confirm, auto-fulfill digital, mark-as-paid, draft order expiry, delete expired orders after, allow unpaid fulfillment, include draft order in voucher usage, edit window |
| `order_number_sequence` | E | — | Per environment numbering |

### F19 — Automation, Customer Data & Messaging
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `visitor` | E | `vis` | Anonymous storefront identity (anonymous_id), merged into `customer` on identify |
| `tracked_event` | E | `tev` | Behavioural + projected domain events per person (partitioned) |
| `customer_attribute_definition` | E | — | Custom profile traits schema (name, type) used in segments & templates |
| `segment` | E | `seg` | Dynamic (rules) or static (manual/CSV) audience |
| `segment_membership` | E | — | Materialized membership with entered_at/exited_at |
| `journey` | E | `jrn` | Automation workflow: trigger type, status, settings (re-entry, goals, exit) |
| `journey_version` | E | `jrv` | Immutable published graph (nodes/edges jsonb) |
| `journey_enrollment` | E | `jen` | One person's run through a journey version (state, current node, context) |
| `journey_step_execution` | E | — | Per-node execution log (partitioned) |
| `scheduled_wakeup` | E | — | Timers for delays / wait-until / time windows |
| `broadcast` | E | `bct` | One-off campaign to a segment |
| `message_template` | E | `tpl` | Email/SMS/push/in-app/webhook templates (Liquid), per locale variants, versions |
| `message_template_version` | E | — | |
| `messaging_channel_config` | E | `mcc` | Email/SMS/push provider configuration (→ F24 connection), sender identities |
| `sender_identity` | E | `sid` | From-addresses / SMS sender IDs, domain verification (SPF/DKIM/DMARC) |
| `message` | E | `msg` | One sent message (recipient, channel, template version, journey/broadcast/transactional source, status) — partitioned (F19.11 ships it unpartitioned) |
| `message_content` | E | — | Rendered body of a message (HTML/text/content) until `message_body_retention_days` |
| `message_event` | E | — | delivered, opened, clicked, bounced, complained, unsubscribed, failed — partitioned |
| `subscription_topic` | E | `stp` | Preference-center topics (newsletter, promotions, product updates, back-in-stock) |
| `messaging_consent` | E | — | Per customer × channel (email/sms/push/whatsapp/viber) × topic: status, source, timestamp, IP, double-opt-in proof |
| `suppression_entry` | E | — | Hard bounces, complaints, manual suppressions |
| `frequency_cap_policy` | E | `fcp` | Max messages per person per window per channel |
| `notification_setting` | E | — | Transactional notifications: system event → template, enabled, channel, recipients (customer/staff) |
| `conversion_attribution` | E | — | Order ↔ message/journey/broadcast attribution (window, model) |

### F20 — Loyalty, Rewards, Referrals
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `loyalty_program` | E | `lpg` | Program settings (currency of points, earn ratio, expiry policy, channels) |
| `loyalty_tier` | E | `ltr` | Tiers with thresholds, benefits, multipliers |
| `loyalty_member` | E | `lmb` | Customer enrollment: balance cache, tier, lifetime points, status |
| `loyalty_earn_rule` | E | `ler` | Earn actions (purchase, signup, review, birthday, referral, social follow, custom event) |
| `loyalty_reward` | E | `lrw` | Redeemable rewards (fixed discount, % discount, free shipping, free product, gift card, custom) |
| `loyalty_points_ledger` | E | `lle` | Immutable ledger: earn (pending/available), redeem, expire, adjust, reverse — with lot expiry |
| `loyalty_redemption` | E | `lrd` | Redemption of reward → generated voucher code / applied checkout discount |
| `referral_program` | E | `rfp` | Referrer & referee rewards, conditions |
| `referral_code` | E | `rfc` | Per customer code/link |
| `referral` | E | `rfl` | Referrer → referee, status (pending, qualified, rewarded, rejected), fraud checks |

### F21 — Content, Navigation, SEO
| Table | Scope | Prefix | Purpose / key relations |
|---|---|---|---|
| `page_type` | E | `ptp` | Content model (Blog post, Landing page, Size guide, FAQ, Store location) |
| `page_type_attribute` | E | — | Attributes (F06) assigned to page type |
| `page` | E | `pag` | Title [T], slug, content (rich text) [T], SEO, publish status/schedule, page_type |
| `page_translation` | E | — | |
| `menu` | E | `mnu` | Navigation menus (header, footer) |
| `menu_item` | E | `mni` | Tree; link to category/collection/page/product/brand/url; name [T] |
| `menu_item_translation` | E | — | |
| `url_redirect` | E | `rdr` | 301/302 redirects (auto from slug changes + manual), hit counter |
| `seo_settings` | E | — | Environment SEO defaults (title templates, robots, sitemap config, structured data org info) |

### F22 — Search, Analytics, Reporting
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `search_settings` | E | — | Searchable fields & weights, facets config per channel |
| `search_synonym` | E | — | Synonym sets per locale |
| `search_redirect` | E | — | Query → URL redirects |
| `search_merchandising_rule` | E | `smr` | Pin/boost/bury rules for queries/categories |
| `search_query_log` | E | — | Queries, result counts, clicks (partitioned) |
| `analytics_daily_sales` | E | — | Rollups by day × channel (orders, GMV, AOV, discounts, taxes, refunds) |
| `analytics_daily_product` | E | — | Rollups by day × variant × channel (views, add-to-carts, units, revenue) |
| `analytics_daily_customer` | E | — | New/returning, cohorts |
| `report_definition` | E | `rpt` | Saved custom reports |
| `report_schedule` | E | — | Scheduled email/export delivery of reports |

### F23 — Import, Export, Bulk
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `import_job` | E | `imp` | Upload file, entity type, mapping, mode (create/update/upsert), status, counts |
| `import_job_error` | E | — | Row-level errors |
| `import_mapping_template` | E | — | Saved column mappings |
| `export_job` | E | `exp` | Entity, filter, fields, format (CSV, XLSX, JSON), status, file asset |
| `bulk_operation` | E | `bop` | Async bulk mutations (price change, publish, tag, delete) with progress, undo snapshot |
| `bulk_operation_item` | E | — | Per-entity result |

### F24 — Integrations
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `integration_definition` | G | `int` | Catalog: key, category (payment, shipping, tax, email, sms, push, erp, accounting, marketplace/feed, analytics, search, cms, helpdesk, fraud, address_validation, pim, wms), capabilities, config schema, auth type |
| `integration_connection` | E | `con` | Installed connector: credentials (secret_ref), settings, status, health |
| `integration_sync_job` | E | — | Scheduled/manual sync runs (e.g. ERP stock import, feed export) |
| `integration_log` | E | — | Request/response logs (redacted), errors — partitioned |
| `integration_mapping` | E | — | External ↔ internal ID/field/status mappings |

### F25 — Dashboard shells
| Table | Scope | Prefix | Purpose |
|---|---|---|---|
| `saved_view` | E | `svw` | Saved list filters/columns per user or shared |
| `user_preference` | G/E | — | UI preferences (theme, density, last environment, pinned items) |
| `staff_notification` | E | `snt` | In-app notification inbox for staff |
| `dashboard_layout` | E | — | Home widget layout per user/role |

---

## 3. Key cross-module foreign keys (fixed)

| From | Column | To | Owner of FK column |
|---|---|---|---|
| `product` | `product_type_id` | `product_type.id` | F07 |
| `product` | `primary_category_id` | `category.id` | F07 |
| `product` | `brand_id` | `brand.id` | F07 |
| `product` / `product_type` / `shipping_method` | `tax_class_id` | `tax_class.id` | F07/F06/F17 |
| `product_media` | `asset_id` | `asset.id` | F07 |
| `stock` | `variant_id`, `warehouse_id` | `product_variant.id`, `warehouse.id` | F10 |
| `stock_reservation` | `checkout_line_id` | `checkout_line.id` | F10 |
| `stock_allocation` | `order_line_id` | `order_line.id` | F10 |
| `checkout` | `channel_id`, `customer_id` | `channel.id`, `customer.id` | F15 |
| `checkout_line` | `variant_id` | `product_variant.id` | F15 |
| `checkout_delivery` | `shipping_method_id` / `pickup_warehouse_id` | `shipping_method.id` / `warehouse.id` | F15 |
| `payment_transaction` | `checkout_id` / `order_id` | `checkout.id` / `sales_order.id` | F16 |
| `sales_order` | `checkout_id`, `customer_id`, `channel_id` | | F18 |
| `order_line` | `variant_id` (nullable: variant may be deleted) | `product_variant.id` | F18 |
| `order_refund` | `transaction_id` | `payment_transaction.id` | F18 |
| `voucher_redemption` | `order_id` | `sales_order.id` | F13 |
| `gift_card` | `source_order_line_id`, `issued_to_customer_id` | | F13 |
| `loyalty_member` | `customer_id` | `customer.id` | F20 |
| `loyalty_redemption` | `voucher_code_id` | `voucher_code.id` | F20 |
| `journey_enrollment` | `customer_id` / `visitor_id` | | F19 |
| `tracked_event` | `customer_id` / `visitor_id` | | F19 |
| `product_review` | `customer_id`, `product_id`, `order_line_id` | | F14 |
| `price_list_assignment` | `customer_group_id` | `customer_group.id` | F12 |
| `promotion` (eligibility) | `customer_group_ids uuid[]` / segment ids | `customer_group.id` / `segment.id` | F13 |
| `asset_usage` | `entity_type`, `entity_id` | any | F09 |
| `role_assignment` | `channel_ids uuid[]` | `channel.id` | F02 |
| `shipment_label` | `fulfillment_id` | `order_fulfillment.id` | F17 |
| `order_fulfillment` | `warehouse_id` | `warehouse.id` | F18 |

---

## 4. Core event catalog (cross-module contract)

Modules emit at least these events (payload = resource snapshot per 01 §9). Consumers: **W** webhooks, **A** automation (F19), **S** search (F22), **N** analytics (F22), **R** recommendations (F11), **L** loyalty (F20).

| Event | Emitter | Consumers | Notes |
|---|---|---|---|
| `product.created/updated/deleted` | F07 | W S R | |
| `product.published/unpublished` | F07 | W S A | per channel; `data.channel_id` |
| `variant.created/updated/deleted` | F07 | W S | |
| `variant.price_changed` | F07 | W A S | `old_price`, `new_price`, `channel_id` — drives price-drop journeys |
| `category.*`, `collection.*`, `brand.*` | F08 | W S | |
| `stock.updated` | F10 | W S | |
| `variant.out_of_stock` / `variant.back_in_stock` | F10 | W A S | per channel availability transitions |
| `stock.low` | F10 | W A | below reorder point (staff alert) |
| `customer.created/updated/deleted` | F14 | W A L N | |
| `customer.signed_in` | F14 | A | |
| `customer.group_membership_changed` | F14 | A W | |
| `wishlist.item_added/removed` | F14 | A R | |
| `review.submitted` / `review.published` | F14 | A L W | |
| `checkout.created/updated` | F15 | W A | `updated` throttled to ≤ 1 per 30 s per checkout for A |
| `checkout.email_captured` | F15 | A | first time an email is attached |
| `checkout.abandoned` | F15 | A W N | emitted once when inactivity > channel threshold, checkout has lines and email/customer |
| `checkout.completed` | F15 | W N | |
| `hosted_checkout.enabled/disabled/settings_updated` | F30 | W | environment-level configuration; no per-shopper events (03 C-26) |
| `payment.transaction.authorized/charged/failed/refunded/canceled` | F16 | W A | |
| `payment.dispute.opened/updated/closed` | F16 | W | |
| `order.created` | F18 | W A L N R | |
| `order.confirmed` | F18 | W A | |
| `order.paid` | F18 | W A L N | charge_status reached `full` |
| `order.fulfillment.created` / `order.fulfillment.shipped` / `order.fulfillment.delivered` | F18 | W A | delivered may come from F17 tracking |
| `order.fulfilled` | F18 | W A | all lines fulfilled |
| `order.cancelled` | F18 | W A L N | |
| `order.refunded` (partial/full) | F18 | W A L N | |
| `order.return.requested/approved/received/completed` | F18 | W A | |
| `order.return.deadline_approaching` | F18 | W A | Once, 3 days before the ship-by date (F18.11) |
| `voucher.code_redeemed` | F13 | W A N | |
| `gift_card.issued/used/balance_changed/expiring/expired` | F13 | W A | |
| `promotion.started/ended` | F13 | W A S | scheduler-driven; triggers re-pricing caches |
| `loyalty.points_earned/redeemed/expired/expiring`, `loyalty.tier_changed`, `referral.qualified/rewarded` | F20 | W A | |
| `message.sent/delivered/opened/clicked/bounced/complained/unsubscribed` | F19 | W N | |
| `journey.enrolled/exited/converted` | F19 | W N | |
| `segment.entered/exited` | F19 | A W | |
| Storefront behavioural: `page_viewed`, `product_viewed`, `product_list_viewed`, `search_performed`, `added_to_cart`, `removed_from_cart`, `checkout_started`, `checkout_step_completed`, `wishlist_added`, `recommendation_clicked`, custom | F19 ingestion | A N R S | sent via Storefront `events.track` / server-side SDK |

---

## 5. Permission resources (codes are `<resource>:<action>`)

| Module | Resources |
|---|---|
| F02 | `org.settings`, `org.members`, `org.roles`, `org.stores`, `org.environments`, `org.audit_log`, `org.sso` |
| F26 | `org.terminology` (org scope); platform-staff codes `platform.i18n:translate/review/publish` (not tenant-assignable) |
| F03 | `org.billing` |
| F04 | `org.api_keys`, `api_keys`, `apps`, `webhooks`, `developer_logs` |
| F05 | `settings`, `channels`, `translations` |
| F06 | `product_types`, `attributes` |
| F07 | `products` (+ `products:read_cost`) |
| F08 | `categories`, `collections`, `brands`, `tags` |
| F09 | `assets` |
| F10 | `warehouses`, `inventory` |
| F11 | `merchandising` |
| F12 | `taxes`, `price_lists` |
| F13 | `discounts`, `gift_cards`, `store_credit` |
| F14 | `customers` (+ `customers:export`, `customers:impersonate`, `customers:erase`), `reviews` |
| F15 | `checkouts` |
| F16 | `payments` (+ `payments:refund`, `payments:capture`) |
| F17 | `shipping` |
| F18 | `orders` (+ `orders:fulfill`, `orders:refund`, `orders:edit`, `orders:cancel`), `returns`, `draft_orders` |
| F19 | `automations` (+ `automations:publish`), `segments`, `messages` (+ `messages:send_broadcast`), `templates` |
| F20 | `loyalty` |
| F21 | `pages`, `page_types`, `menus`, `seo` |
| F22 | `analytics`, `reports`, `search_settings` |
| F23 | `imports`, `exports` |
| F24 | `integrations` |

---

## 6. Registry additions from spec review (2026-12-02)

Tables introduced by the feature docs (marked "NEW — not in registry" there) are hereby registered. The owning doc defines the columns.

| Table | Owner | Scope | Prefix | Purpose |
|---|---|---|---|---|
| `support_access_grant` | F01 | O | `sag` | Org consent for time-boxed platform-support impersonation |
| `scim_group`, `scim_group_member` | F01 | O | `scg` | SCIM-provisioned groups mapped to roles |
| `region` | F02 | G | — (code PK) | Deployable regions (data residency) |
| `platform_release` | F02 | G | `prv` | Platform versions & upgrade channels |
| `environment_snapshot` | F02 | O | `snp` | Backups / restore points |
| `environment_entity_link` | F02 | O | — | Natural-key links between environments for config promotion |
| `config_promotion_item` | F02 | O | — | Items of a staging→production promotion (diff/apply) |
| `audit_log_stream` | F02 | O | `als` | SIEM/S3 audit streaming destinations |
| `plan_price_meter_rate` | F03 | G | — | Metered rates per plan price |
| `usage_event` | F03 | O | — | Idempotent raw usage events (partitioned) |
| `billing_credit_note` | F03 | O | `bcn` | Platform credit notes |
| `usage_alert` | F03 | O | `ual` | Usage threshold alerts |
| `dunning_case` | F03 | O | `dun` | Failed-payment dunning lifecycle |
| `billing_provider_event` | F03 | G | — | Inbox for billing PSP webhooks |
| `developer_settings` | F04 | E | — | 1:1 env: CORS, storefront traffic switch, captcha config, MCP defaults |
| `api_request_log` | F04 | O/E | `req` | Sampled, redacted API request logs |
| `event_type_definition` | F04 | G | — | Event schema registry |
| `event_consumer_cursor` | F04 | E | — | Consumer offsets for event replay |
| `app_problem` | F04 | E | `apb` | App health problems (circuit breaker, errors) |
| `webhook_replay_job` | F04 | E | `whr` | Bulk webhook replays |
| `mcp_toolset` | F04 | E | `mts` | Named MCP tool profiles |
| `store_settings_translation`, `translation_job_item`, `translation_glossary_term` | F05 | E | — | |
| `attribute_group_translation` | F06 | E | — | |
| `product_media_translation` | F07 | E | — | |
| `category_product_pin` | F08 | E | — | Manual pins in category listings |
| `asset_version` | F09 | E | `asv` | File versions behind a stable asset id |
| `media_settings` | F09 | E | — | 1:1 env media settings |
| `warehouse_translation` | F10 | E | — | Pickup instructions etc. |
| `stocktake`, `stocktake_line` | F10 | E | `stc` | Cycle counts |
| `variant_channel_availability` | F10 | E | — | Materialized availability per variant × channel |
| `bundle_definition` | F11 | E | — | Bundle settings (price strategy, allocation method, return policy) |
| `bundle_choice_group_translation`, `recommendation_placement_translation` | F11 | E | — | |
| `post_purchase_offer` | F11 | E | `ppo` | One-click post-purchase upsell offers |
| `merchandising_settings` | F11 | E | — | |
| `recommendation_daily_stat` | F11 | E | — | |
| `vat_number_validation` | F12 | E | — | VIES validation cache/proof |
| `channel_price_lock`, `channel_price_rule_run` | F12 | E | — | Derived-price overrides & runs |
| `promotion_rule_variant`, `promotion_redemption` | F13 | E | — | Materialized rule targets; redemption accounting |
| `discount_code_batch` | F13 | E | `dcb` | Bulk code generation batches |
| `discount_settings`, `discount_daily_stat` | F13 | E | — | |
| `discount_refresh_queue`, `discount_price_state` | F13 | E | — | Materialization / price cache work queue and the boundary index of the read guard (F13.4) |
| `loyalty_order_work` | F20 | E | — | F18 order events queued for purchase points: earn, anchor, reverse (F20.3) |
| `loyalty_event_work` | F20 | E | — | F14 review and F19 newsletter consent events queued for engagement points and review reversals (F20.4) |
| `gift_card_order_work` | F13 | E | — | Paid or fulfilled orders queued for purchase issuance of gift cards (F13.13) |
| `voucher_translation` | F13 | E | — | (03 R-21) |
| `customer_account_settings`, `review_settings` | F14 | E | — | |
| `review_report` | F14 | E | `rrp` | Abuse reports on reviews |
| `payment_webhook_receipt` | F16 | E | — | Inbox for PSP webhooks (idempotency) |
| `channel_payment_method_translation` | F16 | E | — | |
| `order_edit` | F18 | E | `oed` | Post-placement order edit sessions |
| `return_reason_translation` | F18 | E | — | |
| `automation_settings`, `customer_profile`, `journey_node_stat`, `messaging_consent_event`, `message_daily_stat`, `subscription_topic_translation` | F19 | E | — | |
| `push_device` | F19 | E | `pdv` | Push tokens per customer/visitor |
| `event_definition` | F19 | E | `evd` | Custom tracked-event schemas |
| `loyalty_program_channel` | F20 | E | — | |
| `loyalty_tier_history` | F20 | E | `lth` | Member tier changes (append-only) |
| `loyalty_points_lot` | F20 | E | `llt` | Points lots with expiry (FIFO) |
| `seo_audit_run` | F21 | E | `sar` | |
| `seo_audit_issue` | F21 | E | `sai` | |
| `search_index`, `search_index_task` | F22 | E | `sxi` | Index versions (blue/green) & tasks |
| `search_engine_index`, `search_engine_alias`, `search_engine_document` | F22 | E | — | Engine-internal rows of the built-in Postgres search engine (F22.2): physical indexes with their settings, alias → index, and one document per index × entity (weighted `tsvector`s, trigram autocomplete text, identifiers, the JSON document). Written and read only through `SearchEngine` (F22 §8.12); an external engine (F22.12) keeps none of them |
| `analytics_settings`, `analytics_order_fact`, `analytics_sales_ledger`, `analytics_daily_inventory`, `analytics_daily_search` | F22 | E | — | |
| `analytics_job` | F22 | E | `anj` | |
| `report_schedule_run` | F22 | E | `rsr` | |
| `export_schedule` | F23 | E | `exs` | |
| `integration_sync_stream`, `integration_inbound_event` | F24 | E | `iss` | |
| `assistant_conversation` | F25 | E | — | AI assistant threads |
| `customer_type` | F14 | E | `cty` | Customer types (03 C-20) |
| `customer_type_attribute` | F14 | E | — | Attributes (F06, `customer_type` family) assigned to a customer type |
| `customer_attribute_value` | F06 | E | — | Customer × attribute × attribute value assignments |
| `ui_locale` | F26 | G | — (code PK) | UI languages: status, direction, plural rules, fallback chain (03 C-22) |
| `ui_namespace` | F26 | G | — (key PK) | Message namespaces per module |
| `ui_message` | F26 | G | — (key PK) | UI message keys with English ICU source and translator context |
| `ui_translation` | F26 | G | — | Translations per key × locale |
| `ui_glossary_term` | F26 | G | `ugt` | Translation glossary |
| `ui_catalog_build` | F26 | G | `ucb` | Compiled catalogs per release × locale × namespace |
| `ui_message_override` | F26 | O (+E) | `umo` | Org terminology overrides; environment storefront-message overrides |
| `tracking_daily_stat` | F19 | E | — | Daily ingestion counters per event name × source (tracking health, 03 C-23) |
| `analytics_event`, `analytics_session` | F22 | E | — | Event analytics store in the columnar database (03 R-24); derived from `tracked_event` |
| `analytics_order_touchpoint`, `analytics_next_purchase` | F22 | E | — | Multi-touch attribution credit; next-purchase statistics |
| `analytics_insight` | F22 | E | `ain` | Automatic insights (anomalies with drivers) |
| `storefront_client` | F27 | E | `sfc` | Rendering client (Next.js site, app) that pushes layout definitions; served channels (03 C-24) |
| `layout_definition_version` | F27 | E | `ldv` | Immutable pushed definition set (sections, blocks, templates) with compatibility report |
| `storefront_layout` | F27 | E | `lay` | Draft layout per client × target × channel |
| `storefront_layout_revision` | F27 | E | `lrv` | Immutable published layout snapshot incl. translations |
| `storefront_layout_translation` | F27 | E | — | Per-locale values of translatable layout fields |
| `marketing_campaign` | F19 | E | `cmp` | Campaign: objective, window, channels, `utm_campaign`, budget, goal (03 C-25) |
| `marketing_campaign_item` | F19 | E | — | Link campaign → promotion, voucher, code batch, journey, broadcast, segment, layout, page, earn rule, placement (one campaign per item) |
| `hosted_checkout_settings` | F30 | E | — | 1:1 environment: status, managed publishable key, branding, permalink and order-page settings (03 C-26) |
| `hosted_checkout_settings_translation` | F30 | E | — | Per-locale `notice` |
| `hosted_checkout_channel_settings` | F30 | E | — | 1:1 channel: enabled, checkout domain, store/cart URLs, confirmation mode, success URL template, allowed return origins, recovery target |

**Prefixes assigned to existing tables:** `mcp_tool_call` `mtc`, `integration_sync_job` `isj`, `integration_log` `ilg`, `search_synonym` `syn`, `search_redirect` `srd`, `report_schedule` `rsc`, `import_mapping_template` `imt`, `wishlist_item` `wli`, `channel_payment_method` `cpy`, `loyalty_points_ledger` `lle`, `referral_code` `rfc`. Prefix uniqueness was verified across all 182 prefixes (incl. `cty`, `ugt`, `ucb`, `umo`, `ain`, `sfc`, `ldv`, `lay`, `lrv`, `cmp`).

**Columns added for hosted checkout (03 C-26):** `api_key.managed_by` (F04, enum `hosted_checkout`). `environment_domain` kind `checkout` is served by F30 (was "F15 hosted pages").

**Columns added for F26 (03 C-22):** `user_account.show_test_languages`, `user_account.numbering_system` (F01), `organization.default_ui_language` (F02).

**Columns added for behaviour tracking (03 C-23):** `automation_settings.auto_capture`, `automation_settings.tracking_health_thresholds` (F19); `analytics_settings.traffic_source_rules`, `attribution_model_default`, `attribution_lookback_days`, `page_path_query_allowlist`, `insights_enabled`, `insight_sensitivity`; `analytics_order_fact.days_since_previous_order`, `traffic_source`, `landing_path`, `browser_family`, `os_family` (F22).

**Scope changes:** `idempotency_record`, `mcp_session`, `mcp_tool_call`, `api_request_log`, `webhook_endpoint` (org-level endpoints, 03 R-01) and `staff_notification` (org notifications, 03 C-15) allow `environment_id NULL` for org-level rows. `integration_definition` has an optional `environment_id` for custom-app connectors.

**Enum changes:** `attribute.attribute_type` adds `customer_type`; `attribute_group.applies_to` adds `customer_type`, `any` (03 C-20). `asset.kind` adds `external_video`, `spin_360`. F24 integration categories add `whatsapp, viber, oms, invoicing, product_feed, dam, exchange_rates, machine_translation, chat`, and `fiscalization` (2026-12-03, BiH fiscal receipts, 90 §B13). Actor types add `integration`, `agent` (01 §4). `tracked_event.source` adds `storefront_api_auto`; F24 integration categories add `data_warehouse`, `session_replay` (03 C-23).

**Permission resources added:** `developer_settings` (F04), `dashboard`, `assistant` (F25). Customer types reuse `customers:read` / `customers:configure` (no new resource). `layouts`, `layout_definitions` (F27, 03 C-24). `campaigns` (F19, 03 C-25). Full codes: F02 §11.2.3.
