# Feature-coverage checklist (reference: Saleor Cloud + Saleor Core, customer.io, competitors)

Research date: 2026-12-02. Sources: Saleor GraphQL schema on `main` (3.24.0-unreleased, includes 3.22/3.23 additions), Saleor CHANGELOG, docs.saleor.io (cloud/*, extending-dashboard-with-apps, restricting-api-access), docs.customer.io (messaging/*). Enum values below are copied verbatim from the schema.
Mapping to our model: Saleor Cloud **Organization → Project → Environment** ≈ our **Organization → Store**. One Saleor "environment" (one DB + API + dashboard) ≈ one of our stores. Saleor **Channels** sit *inside* one store.
Legend: `[ ]` = check our spec covers it. "(unverified)" = could not confirm from a primary source.

---

## 1. Saleor Cloud: organization-level features (≈ our Organization Dashboard)

### 1.1 Organizations
- [ ] Organization = top-level container for projects, billing, members
- [ ] User can belong to multiple organizations (agency use-case); switcher
- [ ] Onboarding creates an org if user has no invite
- [ ] Org settings: name, primary email (system and suspension notices), billing email (falls back to primary), address (printed on invoices), VAT number (EU)
- [ ] Inactivity lifecycle: inactive dev projects, sandboxes, orgs, or accounts are flagged, notified, suspended, then deleted (reactivation possible before deletion)
- [ ] Org deletion (unverified: no doc found)

### 1.2 Projects
- [ ] Project = one shop. Holds environments. Bound to a single AWS region
- [ ] Project types: **Production project** (1 production env plus N sandboxes per plan) and **Developer project** (sandboxes only, upgradable to production)
- [ ] Snapshots and backups can move between environments of the same project
- [ ] Per-project invoices and billing info

### 1.3 Environments (one Saleor instance: DB, GraphQL API, API Playground, Dashboard)
- [ ] Types: Production (SLA, daily backups, higher limits) and Sandbox (dev/staging/demo, not for live commerce)
- [ ] Create sandbox: name, subdomain, Saleor version; optionally from a snapshot; or duplicate an existing env
- [ ] Promote sandbox to production (brief downtime during migration); demote production to sandbox
- [ ] Change subdomain (warning: apps and allowed origins break)
- [ ] Custom domains (unverified: not in current docs)
- [ ] Version management: per-env on-demand minor upgrades; automatic patch upgrades; automatic minor upgrades for developer-project sandboxes; permission-gated
- [ ] Maintenance mode toggle: API returns a maintenance response and webhooks are not delivered
- [ ] Snapshots: on-demand; automatic daily on production (kept 7 days); restore into an existing env (replaces DB); restore a deleted env from its final snapshot (kept 7 days); apps, webhooks, and plugins disabled when restored to a different domain; documented inclusions and exclusions
- [ ] Data tools: clear business data but keep config; clear orders only; replace DB with sample dataset (erases staff and config)
- [ ] Delete env (automatic final snapshot)
- [ ] Dashboard access via Cloud Console with automatic SSO ("Saleor Cloud Auth")
- [ ] API access restriction: allowed origins (Allow All / list / Dashboard only; dashboard origin always allowed); API password protection (HTTP Basic Auth, intended behind a server-side proxy)
- [ ] Env-level "allow storefront traffic" kill-switch (core `Shop.allowStorefrontTraffic`, 3.23: rejects anonymous and customer calls with 401)
- [ ] Free-plan vs paid-plan sandboxes have different rate limits

### 1.4 Members, roles, and permissions (org level)
- [ ] Invite by email; deactivate (temporary); remove
- [ ] Org-level permissions: Full admin; View Resources (read-only, no dashboard login); Manage Team (can only grant permissions they hold); Manage Finances; Edit Organization; Manage Projects; Manage Production Environments; Manage Sandbox Environments (the last two gate dashboard SSO per env type)
- [ ] Scoped access (for example, sandboxes only)
- [ ] Personal account: profile (first and last name, phone), password and password requirements, MFA, device/session activity, login providers
- [ ] Personal access tokens / CLI tokens (unverified: mentioned as "access tokens" in console docs)

### 1.5 Billing, plans, and usage
- [ ] Single billing account per org shared by all projects; card on file; invoices; VAT
- [ ] Plans: Select, Volume, Enterprise; add-ons Accelerator and Made-to-Measure; monthly or annual (annual = 12 for 10)
- [ ] Usage metering: annual GMV allowance, API-call allowance (50 calls per $1 of GMV), "High Tide" monthly burst (up to 3x), overage per 1k API calls and GMV %, no rollover
- [ ] Engine usage draws down the API allowance
- [ ] Core `Shop.limits`: channels, orders, productVariants, staffUsers, warehouses (per-instance caps)

### 1.6 Regions and infrastructure
- [ ] Regions: EU (Ireland eu-west-1, secondary France eu-west-3), US (N. Virginia us-east-1, secondary Ohio us-east-2); strict data isolation; free cross-region DR replication
- [ ] Region chosen at project creation; migration not documented
- [ ] Saleor "Engine" (open beta): hosts storefronts, apps, jobs, agents
- [ ] "Pulse" and Essential Apps bundled (details unverified)

### 1.7 CLI and automation (unverified, from a docs mirror)
- [ ] `saleor` CLI: organization, project, environment (create, upgrade, auth/basic-auth, origins, maintenance, `--restore-from`), backup (list, create, show, remove, restore with "skip webhooks update"), app, webhook, and similar groups
- [ ] Saleor Configurator: config-as-code for store setup (unverified)

---

## 2. Saleor store-level features (≈ our Store Dashboard)

### 2.1 Catalog: products, categories, collections
- [ ] **Product** fields: name, slug, description (rich text, EditorJS JSON), productType, category, collections, attributes, SEO (title, description), weight, rating (number only, no reviews), taxClass, chargeTaxes (deprecated), externalReference, metadata/privateMetadata, defaultVariant, thumbnail, created/updatedAt
- [ ] Product channel listing (per channel): isPublished, publishedAt, visibleInListings, isAvailableForPurchase, availableForPurchaseAt, add or remove variants from the channel
- [ ] Product media: IMAGE or VIDEO (oEmbed URL), alt, reorder, assign media to variants, translations of alt; thumbnails (sizes 32 to 4096, rounded up; formats ORIGINAL/AVIF/WEBP)
- [ ] Product queries: filter/`where`, full-text search, sort, pricing range per channel, availability, `isAvailable`
- [ ] Bulk: productBulkCreate, productBulkDelete, productBulkTranslate
- [ ] **Category**: tree (parent, level, ancestors, children), name, slug, description, background image + alt, SEO, metadata, externalReference, translations
- [ ] **Collection**: manual product membership + reorder, description, background image, SEO, per-channel publish (isPublished, publishedAt), metadata, translations (no rule-based "smart" collections)
- [ ] Reports: variant margin, revenue, quantityOrdered; `reportProductSales` (top sellers)
- [ ] Removed in 3.23/3.24: preorders (use stock or trackInventory=false), digital products/links, `isDigital` product type

### 2.2 Attributes
- [ ] Attribute types (`AttributeTypeEnum`): PRODUCT_TYPE, PAGE_TYPE, CUSTOMER_TYPE (3.23)
- [ ] **Input types (`AttributeInputTypeEnum`)**: DROPDOWN, MULTISELECT, FILE, REFERENCE, SINGLE_REFERENCE (3.22), NUMERIC, RICH_TEXT, PLAIN_TEXT, SWATCH (color hex or image), BOOLEAN, DATE, DATE_TIME
- [ ] **Entity reference types (`AttributeEntityTypeEnum`)**: PAGE, PRODUCT, PRODUCT_VARIANT, CATEGORY, COLLECTION
- [ ] `referenceTypes`: narrow allowed references to specific ProductTypes or PageTypes (max 100, 3.22)
- [ ] Settings: name, slug, unit (for NUMERIC; `MeasurementUnitsEnum`: MM, CM, DM, M, KM, FT, YD, INCH, SQ_*, CUBIC_*, LITER, QT, PINT, FL_OZ, ACRE_IN, ACRE_FT, G, LB, OZ, KG, TONNE), valueRequired, visibleInStorefront, externalReference, metadata
- [ ] Removed in 3.24: filterableInStorefront, filterableInDashboard, availableInGrid, storefrontSearchPosition
- [ ] Values: name, slug, value (hex), richText, plainText, file (url + contentType), boolean, date, dateTime, reference, externalReference; reorder; translations
- [ ] Bulk: attributeBulkCreate/Update/Delete/Translate, attributeValueBulkDelete/Translate
- [ ] Filtering products, variants, and pages by attribute values (`where`)

### 2.3 Product types
- [ ] name, slug, kind (`ProductTypeKindEnum`: NORMAL, GIFT_CARD), hasVariants, isShippingRequired, default weight, taxClass, metadata
- [ ] Assign product-level attributes and variant-level attributes; reorder; `variantSelection` flag (attributes used for variant pickers)
- [ ] Webhooks PRODUCT_TYPE_CREATED/UPDATED/DELETED (3.24)

### 2.4 Variants
- [ ] sku, name, attributes, trackInventory (default from shop setting), weight, quantityLimitPerCustomer, externalReference, metadata, media, set default variant, reorder
- [ ] Per-channel listing: price, costPrice, **priorPrice** (EU Omnibus "previous price"; manual), isAvailableForPurchase (per variant per channel)
- [ ] Stocks per warehouse (create, update, delete, bulk)
- [ ] Bulk create/update/delete with error policies (`ErrorPolicyEnum`: IGNORE_FAILED, REJECT_EVERYTHING, REJECT_FAILED_ROWS); stock update policy (`StockUpdatePolicyEnum`: SKIP, UPDATE, FORCE)
- [ ] Variant `where` filter by stockAvailability and stock quantity per channel (3.24)

### 2.5 Channels (every setting)
- [ ] Core: name, slug, currencyCode (one currency per channel), defaultCountry, isActive (activate/deactivate), metadata, privateMetadata
- [ ] Assignment: warehouses (ordered; `channelReorderWarehouses` drives allocation priority), shipping zones; derived `countries`
- [ ] Delete channel with option to migrate orders to another channel (unverified detail); `hasOrders`
- [ ] **stockSettings**: allocationStrategy (`AllocationStrategyEnum`: PRIORITIZE_SORTING_ORDER, PRIORITIZE_HIGH_STOCK)
- [ ] **orderSettings**: automaticallyConfirmAllNewOrders, automaticallyFulfillNonShippableGiftCard, expireOrdersAfter (minutes, unpaid checkout orders), deleteExpiredOrdersAfter (days), markAsPaidStrategy (`TRANSACTION_FLOW` or `PAYMENT_FLOW`), allowUnpaidOrders, includeDraftOrderInVoucherUsage, draftOrderLinePriceFreezePeriod (hours, default 24), useLegacyLineDiscountPropagation
- [ ] **checkoutSettings**: useLegacyErrorFlow, automaticallyCompleteFullyPaidCheckouts (deprecated), automaticCompletion {enabled, delay (minutes), cutOffDate}, allowLegacyGiftCardUse (3.23)
- [ ] **paymentSettings**: defaultTransactionFlowStrategy (`AUTHORIZATION` or `CHARGE`), releaseFundsForExpiredCheckouts, checkoutTtlBeforeReleasingFunds (hours), checkoutReleaseFundsCutOffDate
- [ ] **taxConfiguration** (per channel; see 2.20)
- [ ] Webhooks: CHANNEL_CREATED/UPDATED/DELETED/STATUS_CHANGED/METADATA_UPDATED

### 2.6 Warehouses, stock, and allocation
- [ ] Warehouse: name, slug, email, address, companyName, externalReference, metadata, shippingZones
- [ ] `isPrivate` (stock not exposed to storefront) + `clickAndCollectOption` (`WarehouseClickAndCollectOptionEnum`: DISABLED, LOCAL = only this warehouse's stock, ALL = stock from all warehouses)
- [ ] Stock per variant per warehouse: quantity, quantityAllocated, quantityReserved; `stockBulkUpdate`
- [ ] Allocation on order creation using the channel's allocation strategy and warehouse order; "allowStockToBeExceeded" on fulfill; oversold events
- [ ] Checkout stock reservations: reserveStockDurationAnonymousUser / AuthenticatedUser (minutes)
- [ ] Limits: limitQuantityPerCheckout (shop default per line), quantityLimitPerCustomer (variant)
- [ ] Availability by shipping zone, or legacy mode `useLegacyShippingZoneStockAvailability`
- [ ] Stock webhooks: OUT_OF_STOCK / BACK_IN_STOCK (global, IN_CHANNEL, FOR_CLICK_AND_COLLECT), STOCK_UPDATED
- [ ] No inventory transfers, purchase orders, or stock history ledger (gap)

### 2.7 Shipping zones and methods
- [ ] Zone: name, description, countries, `default` (catch-all "rest of world"), warehouses, channels, metadata, priceRange
- [ ] Method ("shipping price") types (`ShippingMethodTypeEnum`): PRICE-based and WEIGHT-based
- [ ] Method settings: name, description (rich text), per-channel price, per-channel minimumOrderPrice and maximumOrderPrice, minimumOrderWeight, maximumOrderWeight, minimumDeliveryDays, maximumDeliveryDays, postal code rules (ranges with `PostalCodeRuleInclusionTypeEnum` INCLUDE or EXCLUDE), excluded products, taxClass, translations, metadata
- [ ] External/dynamic methods via sync webhook SHIPPING_LIST_METHODS_FOR_CHECKOUT; filter via CHECKOUT_FILTER_SHIPPING_METHODS / ORDER_FILTER_SHIPPING_METHODS
- [ ] `deliveryOptionsCalculate` mutation and `Checkout.delivery` (3.23 new delivery model)
- [ ] Click and Collect: warehouse as collection point (`availableCollectionPoints`, `checkoutDeliveryMethodUpdate` accepts a shipping method or warehouse ID)
- [ ] Weight units (`WeightUnitsEnum`): G, LB, OZ, KG, TONNE; shop defaultWeightUnit

### 2.8 Checkout (every setting and capability)
- [ ] Create (channel, lines optional since 3.24, email, addresses + save flags, languageCode, validationRules, metadata); create from an existing order (re-order)
- [ ] Lines: add, update, delete; custom price override with `priceOverrideReason` (apps); forceNewLine; line metadata; isGift lines; priorUnitPrice
- [ ] Addresses: shipping, billing; address validation rules per country (`addressValidationRules`); `preserveAllAddressFields`
- [ ] Email, customerNote, languageCode, attach or detach customer
- [ ] Delivery: shipping method, collection point, `delivery` object, external methods
- [ ] Promo codes: `checkoutAddPromoCode` (voucher; gift card legacy), remove
- [ ] Problems API: CheckoutLineProblemInsufficientStock, CheckoutLineProblemVariantNotAvailable; checkout-level problems
- [ ] Payment: transactions, authorizeStatus and chargeStatus (`NONE, PARTIAL, FULL` / `+OVERCHARGED`), totalBalance, storedPaymentMethods, availablePaymentGateways
- [ ] Complete: `checkoutComplete` / `orderCreateFromCheckout` (apps); automatic completion of fully paid checkouts (channel setting)
- [ ] Tax exemption; displayGrossPrices; stockReservationExpires
- [ ] Shop settings: reserve stock durations, limitQuantityPerCheckout
- [ ] Channel settings: see 2.5 checkoutSettings + paymentSettings (release funds for expired checkouts)
- [ ] Webhooks: CHECKOUT_CREATED/UPDATED/FULLY_AUTHORIZED/FULLY_PAID/METADATA_UPDATED; sync CHECKOUT_CALCULATE_TAXES
- [ ] Gaps: no native abandoned-cart recovery, no saved carts or wishlists

### 2.9 Orders
- [ ] **Statuses (`OrderStatus`)**: DRAFT, UNCONFIRMED, UNFULFILLED, PARTIALLY_FULFILLED, PARTIALLY_RETURNED, RETURNED, FULFILLED, CANCELED, EXPIRED
- [ ] Charge status: NONE, PARTIAL, FULL, OVERCHARGED. Authorize status: NONE, PARTIAL, FULL. Legacy payment status (`PaymentChargeStatusEnum`): NOT_CHARGED, PENDING, PARTIALLY_CHARGED, FULLY_CHARGED, PARTIALLY_REFUNDED, FULLY_REFUNDED, REFUSED, CANCELLED
- [ ] Origin (`OrderOriginEnum`): CHECKOUT, DRAFT, REISSUE, BULK_CREATE
- [ ] **Fulfillment statuses**: FULFILLED, REFUNDED, RETURNED, REPLACED, REFUNDED_AND_RETURNED, CANCELED, WAITING_FOR_APPROVAL
- [ ] Order actions (`OrderAction`): CAPTURE, MARK_AS_PAID, REFUND, VOID
- [ ] Draft orders: create, update, complete, delete, bulk delete, lines, voucher or voucherCode, manual discount, customer, addresses + save flags, shipping method, channel, language, redirectUrl, externalReference, metadata, price-freeze period
- [ ] Order editing: lines create/update/delete (draft and unconfirmed), update addresses, update shipping, order or line manual discounts (fixed/%), notes add and update
- [ ] Confirm (manual when automaticallyConfirmAllNewOrders=false); cancel; bulk cancel; expire; mark as paid (with transaction reference)
- [ ] Fulfill: per warehouse, multi-fulfillment, tracking number + update, notifyCustomer, allowStockToBeExceeded, approval flow (`fulfillmentAutoApprove`, `fulfillmentAllowUnpaid` shop settings), cancel fulfillment (restock to a warehouse)
- [ ] Returns and replacements: `orderFulfillmentReturnProducts` (return lines, optional refund, replace → new REISSUE order), reason + reasonReference (3.23 return settings)
- [ ] Invoices: request (app-generated), create (external URL and number), update, delete, send notification; statuses via `JobStatusEnum` PENDING/SUCCESS/FAILED/DELETED
- [ ] Order import: `orderBulkCreate` (status, lines, fulfillments, transactions, invoices, discounts, gift cards, notes, createdAt, stock policy)
- [ ] Order discount types (`OrderDiscountType`): SALE, VOUCHER, MANUAL, PROMOTION, ORDER_PROMOTION
- [ ] Order-by-token (guest order view), customer order history, `ordersTotal`, `homepageEvents`
- [ ] **Order events (`OrderEventsEnum`)**: DRAFT_CREATED, DRAFT_CREATED_FROM_REPLACE, ADDED_PRODUCTS, REMOVED_PRODUCTS, PLACED, PLACED_FROM_DRAFT, PLACED_AUTOMATICALLY_FROM_PAID_CHECKOUT, OVERSOLD_ITEMS, CANCELED, EXPIRED, ORDER_MARKED_AS_PAID, ORDER_FULLY_PAID, ORDER_REPLACEMENT_CREATED, ORDER_DISCOUNT_ADDED, ORDER_DISCOUNT_AUTOMATICALLY_UPDATED, ORDER_DISCOUNT_UPDATED, ORDER_DISCOUNT_DELETED, ORDER_LINE_DISCOUNT_UPDATED, ORDER_LINE_DISCOUNT_REMOVED, ORDER_LINE_PRODUCT_DELETED, ORDER_LINE_VARIANT_DELETED, UPDATED_ADDRESS, EMAIL_SENT, CONFIRMED, PAYMENT_AUTHORIZED, PAYMENT_CAPTURED, EXTERNAL_SERVICE_NOTIFICATION, PAYMENT_REFUNDED, PAYMENT_VOIDED, PAYMENT_FAILED, TRANSACTION_EVENT, TRANSACTION_CHARGE_REQUESTED, TRANSACTION_REFUND_REQUESTED, TRANSACTION_CANCEL_REQUESTED, TRANSACTION_MARK_AS_PAID_FAILED, INVOICE_REQUESTED, INVOICE_GENERATED, INVOICE_UPDATED, INVOICE_SENT, FULFILLMENT_CANCELED, FULFILLMENT_RESTOCKED_ITEMS, FULFILLMENT_FULFILLED_ITEMS, FULFILLMENT_REFUNDED, FULFILLMENT_RETURNED, FULFILLMENT_REPLACED, FULFILLMENT_AWAITS_APPROVAL, TRACKING_UPDATED, NOTE_ADDED, NOTE_UPDATED, OTHER
- [ ] Order line snapshot data: productName, variantName, sku, unit/undiscounted prices, unitDiscount (reason/type/value), taxRate and tax class snapshot, isGift, isPriceOverridden + reason, allocations, quantityFulfilled, translated names, voucherCode, discounts
- [ ] Order webhooks: CREATED, CONFIRMED, PAID, FULLY_PAID, REFUNDED, FULLY_REFUNDED, UPDATED, CANCELLED, EXPIRED, FULFILLED, METADATA_UPDATED, BULK_CREATED; DRAFT_ORDER_*; FULFILLMENT_*; sync ORDER_CALCULATE_TAXES
- [ ] Gaps: no post-fulfillment order editing (exchanges limited to replace), no partial cancel of a placed order, no order tags (unverified)

### 2.10 Payments and the Transactions API
- [ ] Two systems: legacy Payment API (plugins, `checkoutPaymentCreate`, `paymentCapture/Refund/Void`) and **Transactions API** (apps, recommended)
- [ ] Session flow: `paymentGatewayInitialize` → `transactionInitialize` → `transactionProcess` (sync webhooks PAYMENT_GATEWAY_INITIALIZE_SESSION, TRANSACTION_INITIALIZE_SESSION, TRANSACTION_PROCESS_SESSION)
- [ ] Multiple transactions per checkout or order (split payments, multiple PSPs)
- [ ] TransactionItem: name, message, pspReference, amounts (authorized, authorizePending, charged, chargePending, refunded, refundPending, canceled, cancelPending), availableActions, events, externalUrl, paymentMethodDetails (card brand, last4, exp, and so on), createdBy (user or app), reason/reasonReference, metadata
- [ ] App-side: `transactionCreate`, `transactionUpdate`, `transactionEventReport` (idempotent by pspReference + type)
- [ ] Staff-side: `transactionRequestAction` (charge, refund, cancel with amount); `transactionRequestRefundForGrantedRefund`
- [ ] **Transaction actions (`TransactionActionEnum`)**: CHARGE, REFUND, CANCEL
- [ ] **Transaction event types (`TransactionEventTypeEnum`)**: AUTHORIZATION_SUCCESS, AUTHORIZATION_FAILURE, AUTHORIZATION_ADJUSTMENT, AUTHORIZATION_REQUEST, AUTHORIZATION_ACTION_REQUIRED, CHARGE_ACTION_REQUIRED, CHARGE_SUCCESS, CHARGE_FAILURE, CHARGE_BACK, CHARGE_REQUEST, REFUND_SUCCESS, REFUND_FAILURE, REFUND_REVERSE, REFUND_REQUEST, CANCEL_SUCCESS, CANCEL_FAILURE, CANCEL_REQUEST, INFO
- [ ] Flow strategy (`TransactionFlowStrategyEnum`): AUTHORIZATION, CHARGE (per channel default, passed to the app)
- [ ] Stored payment methods / vaulting: `storePaymentMethod` (`ON_SESSION`, `OFF_SESSION`, `NONE`), list and delete stored methods, tokenization sessions (`paymentGatewayInitializeTokenization`, `paymentMethodInitializeTokenization`, `paymentMethodProcessTokenization`; flow `INTERACTIVE`)
- [ ] Sync webhooks: TRANSACTION_CHARGE_REQUESTED, TRANSACTION_REFUND_REQUESTED, TRANSACTION_CANCELATION_REQUESTED, LIST_STORED_PAYMENT_METHODS, STORED_PAYMENT_METHOD_DELETE_REQUESTED; legacy PAYMENT_LIST_GATEWAYS/AUTHORIZE/CAPTURE/REFUND/VOID/CONFIRM/PROCESS
- [ ] Release funds for expired checkouts (auto-cancel authorizations); overcharge detection
- [ ] Removed in 3.24: Authorize.Net, Razorpay, Braintree, Dummy plugins (Adyen/Stripe via apps)

### 2.11 Refunds and returns
- [ ] **Granted refunds** (`orderGrantRefundCreate/Update`): amount OR lines (id, quantity, per-line reason + reasonReference), grantRefundForShipping, reason text, reasonReference (a Page/Model of the configured type), target transaction; status (`OrderGrantedRefundStatusEnum`): NONE, PENDING, SUCCESS, FAILURE
- [ ] Errors to guard: SHIPPING_COSTS_ALREADY_GRANTED, AMOUNT_GREATER_THAN_AVAILABLE
- [ ] Execute refund via the transaction (`transactionRequestRefundForGrantedRefund`) or manual refund (staff records a REFUND_SUCCESS)
- [ ] Order totals: totalGrantedRefund, totalRefunded, totalRefundPending, totalRemainingGrant
- [ ] **Refund settings** (3.22): `refundReasonReferenceType` (PageType used as the reason taxonomy); clear
- [ ] **Return settings** (3.23): `reasonReferenceType` for returns; fulfillment reason/reasonReference
- [ ] Legacy: `orderRefund`, `orderFulfillmentRefundProducts` (lines, includeShippingCosts, amountToRefund)
- [ ] Gaps: no RMA workflow (customer-initiated return requests, approval, labels), no store credit refunds

### 2.12 Discounts: promotions
- [ ] **Promotion types (`PromotionTypeEnum`)**: CATALOGUE (changes listed variant prices), ORDER (checkout or order-level conditions)
- [ ] Promotion: name, description (rich text), startDate, endDate, externalReference, metadata, translations, events (`PromotionEventsEnum`: PROMOTION_CREATED, PROMOTION_UPDATED, PROMOTION_STARTED, PROMOTION_ENDED, RULE_CREATED, RULE_UPDATED, RULE_DELETED)
- [ ] Rules (many per promotion): name, description, channels, rewardValueType (`FIXED`, `PERCENTAGE`), rewardValue, rewardType (`SUBTOTAL_DISCOUNT`, `GIFT`), gifts (variant IDs; free gift line), translations
- [ ] **Catalogue predicate**: variantPredicate, productPredicate, categoryPredicate, collectionPredicate, nested AND/OR
- [ ] **Order predicate**: discountedObjectPredicate on baseSubtotalPrice / baseTotalPrice (eq, oneOf, range gte/lte), nested AND/OR
- [ ] Discounted price recalculation → PRODUCT_VARIANT_DISCOUNTED_PRICE_UPDATED webhook; PROMOTION_STARTED/ENDED scheduled webhooks
- [ ] Legacy "Sales" API deprecated (SALE_* webhooks remain)
- [ ] Gaps: no BOGO/buy-X-get-Y quantity predicates, no customer-segment eligibility, no usage limits or budgets on promotions, no tiered/volume pricing (verify per version)

### 2.13 Discounts: vouchers
- [ ] Types (`VoucherTypeEnum`): SHIPPING, ENTIRE_ORDER, SPECIFIC_PRODUCT
- [ ] Value type (`DiscountValueTypeEnum`): FIXED, PERCENTAGE; per-channel discountValue and minAmountSpent (currency per channel)
- [ ] **Multiple codes per voucher** (`addCodes`, dashboard bulk generation with prefix and quantity; VoucherCode: code, used, isActive, createdAt); `voucherCodeBulkDelete`
- [ ] Settings: name, startDate, endDate, usageLimit, singleUse (each code once), applyOncePerOrder (cheapest item only), applyOncePerCustomer, onlyForStaff, minCheckoutItemsQuantity, countries (for SHIPPING), catalogue scope (products, variants, collections, categories), externalReference, metadata, translations, `used` counter
- [ ] One voucher per checkout; combinable with promotions (stacking rules: unverified)
- [ ] Webhooks: VOUCHER_CREATED/UPDATED/DELETED/CODES_CREATED/CODES_DELETED/METADATA_UPDATED
- [ ] Voucher code export removed in 3.24 (use API)

### 2.14 Gift cards
- [ ] Fields: code (custom or generated), displayCode, last4, initialBalance, currentBalance, currency, isActive, expiryDate, startDate/endDate (deprecated), tags, assignedTo (user), createdBy/usedBy (+ emails), boughtInChannel, product (when bought), app, note, metadata
- [ ] Actions: create, bulk create (count, balance, tags, expiry, active), activate/deactivate (+ bulk), balance adjust, assign/unassign user, resend (send to customer), add note, delete (+ bulk)
- [ ] Settings: expiryType (`NEVER_EXPIRE`, `EXPIRY_PERIOD`) + expiryPeriod
- [ ] Selling gift cards: product type kind GIFT_CARD; automaticallyFulfillNonShippableGiftCard (channel)
- [ ] Redeem in checkout (legacy via promo code; `allowLegacyGiftCardUse` deprecation flag 3.23), used and refunded in orders
- [ ] Events (`GiftCardEventsEnum`): ISSUED, BOUGHT, UPDATED, ACTIVATED, DEACTIVATED, BALANCE_RESET, EXPIRY_DATE_UPDATED, TAGS_UPDATED, SENT_TO_CUSTOMER, RESENT, NOTE_ADDED, USED_IN_ORDER, REFUNDED_IN_ORDER, BALANCE_ADJUSTED, ASSIGNED_TO_USER, UNASSIGNED_FROM_USER
- [ ] Queries: giftCardTags, giftCardCurrencies; export removed in 3.24

### 2.15 Customers
- [ ] Fields: email, first/last name, isActive, isConfirmed, note, languageCode, externalReference, defaultShipping/BillingAddress, addresses (address book), metadata, dateJoined, lastLogin, updatedAt
- [ ] **Customer types** (3.23): name, slug, isDefault, own attributes (CUSTOMER_TYPE attributes assigned to customers) ≈ customer groups
- [ ] Related: orders, checkouts, gift cards, stored payment methods, events
- [ ] Admin: create, update, delete, bulk delete, bulk update, bulk set active, impersonate (IMPERSONATE_USER permission)
- [ ] Self-service account API: register, confirm (email), set or change password, reset password, request or confirm email change, request or confirm account deletion, manage addresses
- [ ] Auth: JWT (tokenCreate, refresh, verify, deactivate all), external auth (OIDC plugin: url, obtain tokens, refresh, logout, verify)
- [ ] Shop auth settings: enableAccountConfirmationByEmail, allowLoginWithoutConfirmation, passwordLoginMode (`ENABLED`, `CUSTOMERS_ONLY`, `DISABLED`), accountConfirmMergeMode (`MERGE_DISABLED`, `REQUIRE_PASSWORD`: merge guest orders and gift cards on confirm), customerSetPasswordUrl
- [ ] Customer events (`CustomerEventsEnum`): ACCOUNT_CREATED, ACCOUNT_ACTIVATED, ACCOUNT_DEACTIVATED, PASSWORD_RESET_LINK_SENT, PASSWORD_RESET, EMAIL_CHANGED_REQUEST, PASSWORD_CHANGED, EMAIL_CHANGED, PLACED_ORDER, NOTE_ADDED_TO_ORDER, CUSTOMER_DELETED, NAME_ASSIGNED, EMAIL_ASSIGNED, NOTE_ADDED
- [ ] Account webhooks: ACCOUNT_CONFIRMATION_REQUESTED, ACCOUNT_CHANGE_EMAIL_REQUESTED, ACCOUNT_EMAIL_CHANGED, ACCOUNT_SET_PASSWORD_REQUESTED, ACCOUNT_CONFIRMED, ACCOUNT_DELETE_REQUESTED, ACCOUNT_DELETED; ADDRESS_*; CUSTOMER_*; CUSTOMER_TYPE_*

### 2.16 Staff and permissions
- [ ] Staff: email, name, isActive, note, avatar, groups, metadata; create (invite with redirectUrl), update, delete, bulk delete; STAFF_SET_PASSWORD_REQUESTED
- [ ] Staff notification recipients (users or plain emails for order notifications)
- [ ] **Permission groups**: name, permissions, users, **restrictedAccessToChannels** + channels (channel-scoped staff), `userCanManage`; staff cannot grant permissions they lack; `accessibleChannels` computed per user
- [ ] **All `PermissionEnum` values**: MANAGE_USERS, MANAGE_STAFF, IMPERSONATE_USER, MANAGE_APPS, MANAGE_OBSERVABILITY, MANAGE_CHECKOUTS, HANDLE_CHECKOUTS, HANDLE_TAXES, MANAGE_TAXES, MANAGE_CHANNELS, MANAGE_CUSTOMER_TYPES_AND_ATTRIBUTES, MANAGE_DISCOUNTS, MANAGE_GIFT_CARD, MANAGE_MENUS, MANAGE_ORDERS, MANAGE_ORDERS_IMPORT, MANAGE_PAGES, MANAGE_PAGE_TYPES_AND_ATTRIBUTES, HANDLE_PAYMENTS, MANAGE_PLUGINS, MANAGE_PRODUCTS, MANAGE_PRODUCT_TYPES_AND_ATTRIBUTES, MANAGE_SHIPPING, MANAGE_SETTINGS, MANAGE_TRANSLATIONS (25 total)
- [ ] Pseudo-permissions in docs: AUTHENTICATED_USER, AUTHENTICATED_STAFF_USER, AUTHENTICATED_APP, OWNER (object owner)
- [ ] 3.24: apps can no longer be granted MANAGE_APPS; attribute mutations require the permission matching the attribute type
- [ ] Gaps: no field-level permissions, no warehouse-scoped staff, no audit log UI (events per object only)

### 2.17 Apps, extensions, and plugins
- [ ] App types (`AppTypeEnum`): LOCAL (custom, token-based) and THIRDPARTY (installed from manifest URL)
- [ ] Install flow: fetch manifest, approve permissions, install, retry or delete failed installation, activate/deactivate, delete; `appInstallations` status; installation domain allow-listing
- [ ] Manifest: id, version, name, about, permissions, appUrl, configurationUrl, tokenTargetUrl, dataPrivacy(Url), homepageUrl, supportUrl, author, brand (logo), audience, requiredSaleorVersion, webhooks, extensions
- [ ] App tokens: create, delete, verify; app self-update; app problems (create, dismiss: surfaced in dashboard); `breakerState` circuit breaker (CLOSED/HALF_OPEN/OPEN) for sync webhooks + `appReenableSyncWebhooks`
- [ ] **Dashboard extensions**: targets POPUP, APP_PAGE, NEW_TAB (GET or POST), WIDGET (GET or POST). Mounts (56): HOMEPAGE_WIDGETS, SEARCH_ACTION (command palette; `views`, `aliases`), NAVIGATION_{CATALOG, ORDERS, CUSTOMERS, DISCOUNTS, TRANSLATIONS, PAGES}, and for each of CATEGORY, COLLECTION, GIFT_CARD, CUSTOMER, PRODUCT, ORDER, DRAFT_ORDER, DISCOUNT, VOUCHER, PAGE, PAGE_TYPE, MENU: `*_OVERVIEW_CREATE`, `*_OVERVIEW_MORE_ACTIONS`, `*_DETAILS_MORE_ACTIONS`, plus `*_DETAILS_WIDGETS` for COLLECTION, GIFT_CARD, CUSTOMER, PRODUCT, ORDER, DRAFT_ORDER, VOUCHER
- [ ] App Store / marketplace of first-party apps (Adyen, Stripe, AvaTax, CMS, Klaviyo, Segment, SMTP, search, invoices, products feed, and others: unverified current list)
- [ ] Legacy plugins: config types PER_CHANNEL or GLOBAL; `pluginUpdate`; `externalNotificationTrigger`

### 2.18 Webhooks
- [ ] Webhook: name, targetUrl (HTTP(S) or SQS/Google Pub/Sub, unverified for Cloud), isActive, asyncEvents, syncEvents, **subscription query** (GraphQL payload shaping), customHeaders, secretKey (legacy HMAC; JWS signature with JWKS), payloadGeneration (`DEFERRED`/`IMMEDIATE`, 3.23), identifier
- [ ] Delivery log (eventDeliveries + attempts), manual retry (`eventDeliveryRetry`), `webhookDryRun`, `webhookTrigger`, sample payloads
- [ ] Sync webhooks: response-driven (timeouts, circuit breaker)
- [ ] **Async event categories** (~150): ACCOUNT_*, ADDRESS_*, APP_*, ATTRIBUTE_*, ATTRIBUTE_VALUE_*, CATEGORY_*, CHANNEL_*, GIFT_CARD_*, MENU_*, MENU_ITEM_*, ORDER_*, FULFILLMENT_*, DRAFT_ORDER_*, SALE_* (legacy), PROMOTION_* (incl. STARTED/ENDED), PROMOTION_RULE_*, INVOICE_*, CUSTOMER_*, CUSTOMER_TYPE_*, COLLECTION_*, PRODUCT_*, PRODUCT_TYPE_*, PRODUCT_MEDIA_*, PRODUCT_VARIANT_* (incl. stock and discounted-price events), CHECKOUT_*, NOTIFY_USER, PAGE_*, PAGE_TYPE_*, PERMISSION_GROUP_*, SHIPPING_PRICE_*, SHIPPING_ZONE_*, STAFF_*, TRANSACTION_ITEM_METADATA_UPDATED, TRANSLATION_CREATED/UPDATED, WAREHOUSE_*, VOUCHER_*, OBSERVABILITY, THUMBNAIL_CREATED, SHOP_METADATA_UPDATED, PRODUCT_EXPORT_COMPLETED, ANY_EVENTS
- [ ] **Sync events (23)**: PAYMENT_LIST_GATEWAYS, PAYMENT_AUTHORIZE, PAYMENT_CAPTURE, PAYMENT_REFUND, PAYMENT_VOID, PAYMENT_CONFIRM, PAYMENT_PROCESS, CHECKOUT_CALCULATE_TAXES, ORDER_CALCULATE_TAXES, TRANSACTION_CHARGE_REQUESTED, TRANSACTION_REFUND_REQUESTED, TRANSACTION_CANCELATION_REQUESTED, SHIPPING_LIST_METHODS_FOR_CHECKOUT, CHECKOUT_FILTER_SHIPPING_METHODS, ORDER_FILTER_SHIPPING_METHODS, PAYMENT_GATEWAY_INITIALIZE_SESSION, TRANSACTION_INITIALIZE_SESSION, TRANSACTION_PROCESS_SESSION, LIST_STORED_PAYMENT_METHODS, STORED_PAYMENT_METHOD_DELETE_REQUESTED, PAYMENT_GATEWAY_INITIALIZE_TOKENIZATION_SESSION, PAYMENT_METHOD_INITIALIZE_TOKENIZATION_SESSION, PAYMENT_METHOD_PROCESS_TOKENIZATION_SESSION
- [ ] Metadata-only changes emit only `*_METADATA_UPDATED` (legacy flag `useLegacyUpdateWebhookEmission`)
- [ ] Observability webhooks (API call and event-delivery logs; MANAGE_OBSERVABILITY)

### 2.19 Notifications and email
- [ ] Core no longer sends email itself (SendGrid plugin removed in 3.24); NOTIFY_USER + account/order webhooks → SMTP or email app
- [ ] Shop: defaultMailSenderName, defaultMailSenderAddress; staff notification recipients
- [ ] Gap: no built-in template editor (app-provided, for example the SMTP app with MJML: unverified)

### 2.20 Taxes
- [ ] Tax classes: name, per-country rates, metadata; assigned to product, product type, shipping method
- [ ] Tax configuration **per channel**: chargeTaxes, taxCalculationStrategy (`FLAT_RATES`, `TAX_APP`), displayGrossPrices, pricesEnteredWithTax, taxAppId (pick a specific tax app), useWeightedTaxForShipping
- [ ] **Per-country overrides** inside a channel: chargeTaxes, strategy, displayGrossPrices, taxAppId, useWeightedTaxForShipping
- [ ] Country tax rates per tax class (`taxCountryConfigurationUpdate/Delete`) incl. default country rate
- [ ] Tax exemption on a checkout or order (`taxExemptionManage`)
- [ ] Tax apps (AvaTax, and others) via sync CHECKOUT_CALCULATE_TAXES / ORDER_CALCULATE_TAXES; `availableTaxApps`
- [ ] Order snapshot: shippingTaxRate, shippingTaxClass*, line taxRate and taxClass*
- [ ] Permissions: MANAGE_TAXES, HANDLE_TAXES

### 2.21 Translations
- [ ] Languages: `LanguageCodeEnum` (~779 language and locale codes); shop `languages`
- [ ] Translatable kinds: ATTRIBUTE, ATTRIBUTE_VALUE, CATEGORY, COLLECTION, MENU_ITEM, PAGE, PRODUCT, PRODUCT_MEDIA, PROMOTION, PROMOTION_RULE, SALE, SHIPPING_METHOD, VARIANT, VOUCHER; plus shop settings (headerText, description) via `shopSettingsTranslate`
- [ ] Translated fields include names, descriptions (rich text), SEO title and description, slugs (unverified), alt text
- [ ] Bulk translate (products, variants, attributes, values); TRANSLATION_CREATED/UPDATED webhooks; `translations` query listing by kind
- [ ] Checkout and order `languageCode` (for notifications); translated product names on order lines

### 2.22 Metadata
- [ ] Public `metadata` + `privateMetadata` (key/value strings) on nearly every object (products, variants, orders, lines, checkout, lines, transactions, users, channels, warehouses, shipping, vouchers, promotions, gift cards, pages, menus, apps, tax classes, shop, fulfillments, invoices)
- [ ] `metafield(key)` / `metafields(keys)` selective reads; update or delete mutations; filter by metadata; `*_METADATA_UPDATED` webhooks
- [ ] Gap vs Shopify: no typed, validated metafield definitions (Saleor uses attributes for typed data)

### 2.23 Pages / "Models" (CMS-lite)
- [ ] Dashboard renamed Pages → **Models** (API still `page`/`pageType`)
- [ ] Page types (model types): name, slug, attributes (PAGE_TYPE attributes), reorder, metadata
- [ ] Pages: title, slug, content (rich text), attributes, isPublished, publishedAt, SEO, translations, metadata; bulk publish and delete; `where` filter and full-text search (3.22)
- [ ] Usage: reference targets for attributes (PAGE entity), refund and return reason taxonomies, structured content (size charts, brands, stores)

### 2.24 Menus / "Structures" and navigation
- [ ] Dashboard renamed Menus → **Structures** (Configuration → Navigation); API `menu`/`menuItem`
- [ ] Menu: name, slug, metadata; nested items (parent, level, children)
- [ ] Menu item links to: category, collection, page, or external URL; move or reorder (`menuItemMove`); translations
- [ ] `assignNavigation` (legacy main/secondary)
- [ ] Dashboard "navigation pins" (blog, unverified details)

### 2.25 Site settings (Shop)
- [ ] name, description, headerText, companyAddress, domain (via PUBLIC_URL; `shopDomainUpdate` removed), defaultCountry, countries, languages, version, schemaVersion, limits
- [ ] Inventory: trackInventoryByDefault, defaultWeightUnit, reserveStock durations, limitQuantityPerCheckout, useLegacyShippingZoneStockAvailability
- [ ] Fulfillment: fulfillmentAutoApprove, fulfillmentAllowUnpaid
- [ ] Accounts: enableAccountConfirmationByEmail, allowLoginWithoutConfirmation, passwordLoginMode, accountConfirmMergeMode, customerSetPasswordUrl
- [ ] Email sender defaults; staff notification recipients
- [ ] Addresses: preserveAllAddressFields
- [ ] API: allowStorefrontTraffic
- [ ] Taxes (deprecated at shop level: includeTaxesInPrices, displayGrossPrices, chargeTaxesOnShipping → per channel)
- [ ] Gift card settings; refund settings; return settings
- [ ] `announcements` (title, messageHtml, importance, type: platform notices to dashboard)

### 2.26 Exports and imports
- [ ] `exportProducts`: fileType (`CSV`, `XLSX`), scope (`ALL`, `IDS`, `FILTER`), exportInfo (fields, attributes, warehouses, channels); async job with emailed link; exportFiles list; export events (EXPORT_PENDING, EXPORT_SUCCESS, EXPORT_FAILED, EXPORT_DELETED, EXPORTED_FILE_SENT, EXPORT_FAILED_INFO_SENT); PRODUCT_EXPORT_COMPLETED webhook
- [ ] Gift card and voucher code exports removed in 3.24
- [ ] Imports: no native CSV import UI in core; bulk mutations (productBulkCreate, productVariantBulkCreate/Update, attributeBulkCreate/Update, customerBulkUpdate, stockBulkUpdate, giftCardBulkCreate, orderBulkCreate); file upload (`fileUpload`)
- [ ] Bulk delete limited to 100 IDs per call (3.24, configurable)

### 2.27 Dashboard UX (cross-cutting)
- [ ] Home: sales and activity summary, orders to fulfill or capture, low-stock alerts (unverified exact widgets) + app HOMEPAGE_WIDGETS
- [ ] Datagrid lists with column picker, saved filter presets, bulk actions; command palette (SEARCH_ACTION)
- [ ] Channel picker on product and price screens; per-channel availability matrix
- [ ] Activity timelines on orders, customers, gift cards; notes

### 2.28 API platform
- [ ] GraphQL only (plus Apollo Federation `_entities`/`_service`); cursor pagination; `where` filters; full-text search; channel-scoped queries
- [ ] Query cost or complexity limits; rate limits per plan (Cloud)
- [ ] OpenTelemetry tracing (3.24 extended)

---

## 3. customer.io capability list (journeys and messaging)

### 3.1 Data model
- [ ] People (identified + anonymous), attributes (incl. JSON, timestamps), events (named, with properties), page and screen views, devices (push tokens)
- [ ] Custom **objects** (for example, accounts, courses) + **relationships** (person ↔ object with relationship attributes); object types
- [ ] **Collections** (lookup tables usable in Liquid; synced from cloud storage)
- [ ] Imports (CSV), Track/Pipelines APIs, SDKs (web, iOS, Android, React Native, Flutter), Reverse ETL from warehouses (unverified naming), data-out (webhooks, warehouse syncs, Pipelines destinations)
- [ ] Geofences (Premium and Enterprise)

### 3.2 Segmentation
- [ ] Data-driven segments (attributes, events with property filters and counts, timestamps "within past X days", devices, message activity, object/relationship conditions, nested AND/OR)
- [ ] Manual segments (API or CSV), snapshot segments, AI segment builder
- [ ] JSON and timestamp conditions; segment membership as trigger, filter, branch, exit, goal
- [ ] Ad audiences (sync segments to Facebook/Google and similar)

### 3.3 Automations (campaigns): triggers and frequency
- [ ] Triggers: Attribute or Segment (match All or At least one), Event (with event-data filters), Form submission (connected forms, Facebook Lead Ads), Important date (person or object date attribute; on, before, or after by N days; Once, Monthly, Yearly; time of day in the person's timezone), Object/relationship, Geofence (enter, dwell, exit), Webhook (external payload), Segment change (deprecated), API-triggered broadcast
- [ ] Entry audience: current matches + future, or future only
- [ ] Re-entry/frequency: Attribute/Segment: once (default), every re-match (with minimum wait), at fixed intervals. Event: one time, on every event (default), once within a time period. Form: every submission, once ever, once per period. Date: once, monthly, yearly
- [ ] Filters: segment in or not in; event property filters
- [ ] Scheduling: start and stop dates, statuses (draft, active, paused, stopped/archived); edit live automations (triggers, goals, workflow with migration options)

### 3.4 Workflow blocks
- [ ] Messages: Email, SMS/MMS, Push (mobile + web push), In-app (modal, inline, multi-step, forms, surveys), Inbox (notification inbox), WhatsApp, LINE, Slack, Live notifications; webhook (send and receive data)
- [ ] Per-message: A/B test variants, action conditions (skip unless), send mode (queue draft, send automatically, don't send), holdout tests, "wait before continuing journey"
- [ ] Delays: Time delay; **Time window** (allowed days and hours in the person's timezone); **Wait until** (event performed, segment entered, attribute condition, with max wait and multiple paths: first match wins); recommended send time (send-time optimization)
- [ ] Branches: True/false; Multi-split (by attribute or segment values); Random cohort (percentage splits; cohort tests)
- [ ] Data actions: Update person attributes, Create or update person, Send event, Batch update, Query collections, Query objects, Create/update objects and relationships (unverified exact block names), Send and receive data (webhook with response mapping into journey data)
- [ ] Exit block (end of path, reconnectable); sticky notes
- [ ] Personalize actions with JavaScript (unverified scope)

### 3.5 Goals, exits, and limits
- [ ] **Conversion goals**: performs event (with data filters), enters segment, leaves segment; window up to 90 days from delivery; attribution anchor: sent, opened, or clicked (last-touch per automation); exit-on-conversion is configured via exit conditions
- [ ] **Exit conditions** (OR'ed): profile attributes, events performed or not, segment in or not in, geofence, object conditions; default: exit when no longer matching trigger or filter; grace periods
- [ ] **Message frequency limits** (workspace-level: max messages per person per period, per channel; review and retry blocked messages); per-automation **rate limit** (1 to 60,000 messages per minute per channel; expire after 24h)
- [ ] SMS quiet hours; per-person timezone sending

### 3.6 Broadcasts and transactional
- [ ] One-time broadcasts (segment audience, scheduled, timezone-aware)
- [ ] API-triggered broadcasts (payload data in Liquid as `trigger.*`)
- [ ] Transactional API (email, push, SMS, WhatsApp, in-app, inbox) with templates, delivery tracking, "send to unsubscribed" option for transactional

### 3.7 Content and templating
- [ ] **Liquid**: `customer.*` (person attributes), `event.*` (trigger event data), `trigger.*` (API payloads), objects and relationships, collections, journey data (`journey.*`, unverified naming), snippets (reusable content), filters and tags, conditional content, loops; composer error handling
- [ ] Design Studio: visual + code editor, MJML, components (custom with slots, directives, loops), global styles, dark mode, accessibility review, versions, collaboration and feedback, test sends
- [ ] Email: layouts, drag-and-drop and code editors, AMP, custom headers, preheader, multiple from-addresses, attachments
- [ ] Localization: per-language message variants via locale attribute; translation metrics
- [ ] Message Library

### 3.8 Subscriptions and compliance
- [ ] **Subscription center**: multiple subscription topics (opt-in or opt-out defaults), branded hosted page, multi-language, preferences via API ("outside the center"), preference metrics, migration
- [ ] Global unsubscribe, RFC 8058 one-click unsubscribe, consent records, open-tracking consent
- [ ] SMS opt-in and opt-out keywords, inbound replies; WhatsApp templates and approvals; double opt-in recipes
- [ ] Deliverability: domain auth, dedicated IPs, suppression lists, link tracking with own domain, custom SMTP providers

### 3.9 Analytics
- [ ] Per-message metrics (sent, delivered, opened, clicked, converted, bounced, spam, unsubscribed), journey metrics, click heatmaps, A/B and cohort results, workspace performance dashboard, reports, message activity log per person, failed-message resend

---

## 4. Common features elsewhere that Saleor lacks (or only partially has)

- [ ] **Product bundles/kits**: Shopify Bundles, Medusa inventory kits; Saleor: none (model via reference attributes + app logic)
- [ ] **Product relations/cross-sell/upsell/related products**: Shopify recommendations, commercetools product references; Saleor: only REFERENCE attributes, no recommendation engine
- [ ] **Product reviews and ratings**: commercetools Reviews API, Shopify via app; Saleor: only a `rating` number field
- [ ] **Loyalty/points/rewards and store credit**: Shopify store credit; Saleor: gift cards only
- [ ] **B2B price lists, customer-specific and tiered/volume pricing**: Medusa price lists + customer groups, commercetools standalone prices and price selection by customer group, Shopify B2B catalogs; Saleor: per-channel prices only (customer types since 3.23, no pricing link)
- [ ] **B2B companies/business units, buyer roles, approval rules, quotes, payment terms (net 30), purchase orders**: commercetools Business Units, Quotes, and Approval Flows; Shopify B2B; Saleor: none
- [ ] **Subscriptions/recurring orders**: Shopify selling plans, commercetools Recurring Orders; Saleor: none (stored payment methods + `checkoutCreateFromOrder` are building blocks)
- [ ] **Markets** (country groups with currency, language, domain, pricing adjustments, duties, and import taxes): Shopify Markets; Saleor channels ≈ market but one currency per channel, no automatic FX rounding, no duties
- [ ] **Multi-currency per storefront with FX conversion**: Shopify; Saleor needs a channel per currency
- [ ] **Abandoned checkout recovery**: Shopify; Saleor: data only (no emails or flows)
- [ ] **Customer segments, tags, marketing consent fields**: Shopify; Saleor: customer types + metadata only
- [ ] **Order editing after payment, exchanges, claims**: Medusa order edits, exchanges, claims; Shopify order editing; Saleor: draft or unconfirmed edits, replace via return
- [ ] **RMA/returns portal** (customer-initiated return requests, return labels, restocking fees): Medusa returns, Shopify; Saleor: staff-side only
- [ ] **Inventory transfers, purchase orders, stock adjustment history and reasons**: Shopify; Saleor: none
- [ ] **Shopping lists/wishlists and saved carts**: commercetools Shopping Lists; Saleor: none
- [ ] **Search, merchandising, and faceted navigation**: commercetools Product Search; Saleor: basic full-text, facets via apps (Algolia)
- [ ] **URL redirects and SEO tooling** (sitemaps, redirects manager): Shopify; Saleor: none (storefront concern)
- [ ] **Typed custom fields/metaobjects**: Shopify metafield definitions + metaobjects, commercetools custom types; Saleor: attributes + Models partially cover
- [ ] **Product option sets/line-item customization** (engraving, personalization): Shopify line item properties; Saleor: line metadata only
- [ ] **Preorders/backorders and digital downloads**: Shopify; Saleor removed both (3.23/3.24)
- [ ] **POS/in-store selling**: Shopify POS; Saleor: none (Click&Collect only)
- [ ] **Built-in analytics/reports** (sales by channel or product, cohort, LTV): Shopify Analytics; Saleor: minimal home widgets
- [ ] **Workflow automation** (Shopify Flow), **scripts/functions** for custom discounts and shipping (Shopify Functions, commercetools API Extensions); Saleor: sync webhooks + apps
- [ ] **Promotion budgets/usage caps, BOGO and quantity-based rules, customer-group eligibility, campaigns**: Medusa promotions (buyget type, campaign budgets), commercetools cart discounts with stacking modes; Saleor promotions lack these
- [ ] **Stores/product selections** (assortment per store): commercetools Stores + Product Selections; Saleor: channel listings only
- [ ] **Sales channels separate from regions** (Medusa sales channels × regions); Saleor conflates in channel
- [ ] **Duties and landed-cost calculation, address autocomplete, fraud analysis**: Shopify; Saleor: via apps only
- [ ] **Staff audit log** (who changed what, across entities): commercetools Audit Log; Saleor: per-entity events only
