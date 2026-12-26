import { Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { closeDatabase } from '@commerce/db';
import type { AuthRuntime } from '@commerce/auth';
import { registry as platformRegistry } from '@commerce/contracts';
import { ApiKeysModule, type ApiKeysModuleOptions } from './api-keys/api-keys.module.js';
import type { ApiKeyOptions } from './api-keys/ports.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { databaseDirectory } from './dashboard/database-directory.js';
import type { DashboardDirectory } from './dashboard/ports.js';
import { GatewayModule, type GatewayOptions } from './gateway/gateway.module.js';
import type { GatewayConfig } from './gateway/tokens.js';
import { BrandsModule } from './brands/brands.module.js';
import { F11BundleComponents } from './merchandising/inventory-links.js';
import { MerchandisingModule } from './merchandising/merchandising.module.js';
import { LoyaltyModule } from './loyalty/loyalty.module.js';
import { ContentModule, type ContentModuleConfig } from './content/content.module.js';
import { ContentCategoryRedirects } from './content/category-redirects.js';
import { resolveContentDependencies } from './content/ports.js';
import { EngineProductStock } from './content/product-stock.js';
import { CustomersModule } from './customers/customers.module.js';
import { AppInvoiceProviders } from './extensions/invoices.js';
import { AppReviewModeration } from './extensions/review-moderation.js';
import { AppRiskExtensions } from './extensions/order-risk.js';
import { OrderFromCheckout } from './orders/from-checkout.js';
import { OrdersModule } from './orders/orders.module.js';
import { shipmentData } from './shipping/personal-data.js';
import { downloadData } from './products/personal-data.js';
import { orderData } from './orders/personal-data.js';
import { checkoutData } from './checkout/personal-data.js';
import { paymentData } from './payments/personal-data.js';
import { giftCardAndCreditData } from './discounts/personal-data.js';
import { loyaltyData } from './loyalty/personal-data.js';
import { messagingData } from './automations/personal-data.js';
import { stockNotificationData } from './inventory/personal-data.js';
import { searchData } from './search/personal-data.js';
import { taxExemptionData } from './taxes/personal-data.js';
import { OrderHistoryOfF18 } from './orders/history.js';
import { OrderNumberSequences } from './orders/numbering.js';
import {
  OrderGrantedRefunds,
  OrderPaymentStatuses,
  OrderPaymentTargets,
} from './orders/payment-bridge.js';
import { resolveOrderDependencies, type OrdersModuleOptions } from './orders/ports.js';
import { ChannelOrderSettingsProvider } from './orders/settings.js';
import { AutomationsModule } from './automations/automations.module.js';
import { JourneysModule, type JourneysModuleOptions } from './journeys/journeys.module.js';
import { BroadcastsModule, type BroadcastsModuleOptions } from './broadcasts/broadcasts.module.js';
import {
  resolveAutomationDependencies,
  type AutomationsModuleOptions,
} from './automations/ports.js';
import { WarehousesModule } from './warehouses/warehouses.module.js';
import { ShippingModule } from './shipping/shipping.module.js';
import { AppCarrierExtensions } from './extensions/carriers.js';
import { AppShippingExtensions } from './extensions/shipping-methods.js';
import { F18ReviewPurchases } from './orders/review-purchases.js';
import { HostedCheckoutModule } from './hosted-checkout/hosted-checkout.module.js';
import type { HostedCheckoutModuleOptions } from './hosted-checkout/ports.js';
import { CustomerTokenExchange } from './customers/token-exchange.js';
import type { ShippingModuleOptions } from './shipping/ports.js';
import { PaymentsModule, type PaymentsModuleConfig } from './payments/payments.module.js';
import { resolvePaymentsDependencies } from './payments/ports.js';
import { ChannelPaymentSettingsProvider } from './payments/settings.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import { resolveWebhookDependencies, type WebhooksModuleOptions } from './webhooks/ports.js';
import { SyncExtensionClient, type SyncExtensionOptions } from './extensions/client.js';
import { ExtensionsModule } from './extensions/extensions.module.js';
import { AppPaymentExtensions } from './extensions/payments.js';
import { DeveloperSettingsModule } from './developer-settings/developer-settings.module.js';
import { DeveloperLogsModule } from './developer-logs/developer-logs.module.js';
import type { CachePurger } from '@commerce/events';
import type { WarehousesModuleOptions } from './warehouses/ports.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { F19BackInStockSender } from './inventory/back-in-stock.js';
import { F19GiftCardMailer } from './discounts/gift-card-mailer.js';
import { F19ReferralInviteSender } from './loyalty/invite-sender.js';
import { resolveInventoryDependencies, type InventoryModuleOptions } from './inventory/ports.js';
import { EngineStockAvailability } from './inventory/storefront-availability.js';
import { DiscountPriceGuard } from './discounts/catalogue-cache.js';
import { DiscountsModule, type DiscountsModuleConfig } from './discounts/discounts.module.js';
import { DiscountRefundCredits } from './discounts/refund-credits.js';
import { resolveDiscountDependencies } from './discounts/ports.js';
import { PriceListsModule, type PriceListsModuleConfig } from './price-lists/price-lists.module.js';
import { CheckoutModule } from './checkout/checkout.module.js';
import {
  CheckoutAndOrderStatuses,
  CheckoutAndOrderTargets,
  CheckoutPaymentBridge,
} from './checkout/payment-bridge.js';
import type { CheckoutModuleOptions } from './checkout/ports.js';
import { ChannelCheckoutSettingsProvider } from './checkout/settings.js';
import { ChannelDiscountsProvider } from './discounts/channel-discounts.js';
import {
  IntegrationsModule,
  type IntegrationsModuleConfig,
} from './integrations/integrations.module.js';
import {
  ChannelInventorySettingsProvider,
  channelWarehouseAssignments,
} from './inventory/channel-inventory.js';
import { resolveCustomerDependencies, type CustomersModuleOptions } from './customers/ports.js';
import type { BrandsModuleOptions } from './brands/ports.js';
import type { MerchandisingModuleOptions } from './merchandising/ports.js';
import type { LoyaltyModuleOptions } from './loyalty/ports.js';
import { CategoriesModule, type CategoriesModuleOptions } from './categories/categories.module.js';
import {
  CollectionsModule,
  type CollectionsModuleConfig,
} from './collections/collections.module.js';
import {
  AttributesModule,
  resolveAttributeDependencies,
  type AttributesModuleOptions,
} from './attributes/attributes.module.js';
import { MediaAttributeAssets } from './attributes/assets.js';
import { DatabaseAttributeAssignments } from './attributes/assignments.js';
import { DatabaseAttributeFilters } from './attributes/filters.js';
import { EntityReferenceTargets } from './attributes/reference-targets.js';
import { brandReferences } from './brands/reference-targets.js';
import { categoryReferences } from './categories/reference-targets.js';
import { collectionReferences } from './collections/reference-targets.js';
import { existingPageTypes, pageReferences } from './content/reference-targets.js';
import { productReferences, variantReferences } from './products/reference-targets.js';
import { StoreSettingsModule } from './store-settings/store-settings.module.js';
import { ChannelsModule } from './channels/channels.module.js';
import { LayoutsModule } from './layouts/layouts.module.js';
import type { LayoutsDependencies } from './layouts/ports.js';
import { LocalesModule } from './locales/locales.module.js';
import { ExchangeRatesModule } from './exchange-rates/exchange-rates.module.js';
import { TaxesModule, type TaxesModuleConfig } from './taxes/taxes.module.js';
import { ChannelSettingsRegistry } from './channels/providers.js';
import { ChannelShippingProvider } from './shipping/channel-shipping.js';
import { CarrierConnectionReferences } from './shipping/carriers/references.js';
import { ChannelTaxSettingsProvider } from './taxes/channel-tax.js';
import { NoTaxProviders } from './taxes/ports.js';
import { DatabaseAuditWriter } from './audit/writer.js';
import { DashboardLayoutsModule } from './dashboard-layouts/dashboard-layouts.module.js';
import { SavedViewsModule } from './saved-views/saved-views.module.js';
import { StaffNotificationsModule } from './staff-notifications/staff-notifications.module.js';
import { DbDefaultLocaleSwap } from './translations/locale-swap.js';
import { TranslationsModule } from './translations/translations.module.js';
import { DbChannelCodes, DbChannelCountries, DbEnvironmentLocales } from './channels/db-ports.js';
import { ProductsModule, type ProductsModuleOptions } from './products/products.module.js';
import { SearchModule, type SearchModuleConfig } from './search/search.module.js';
import { MediaModule, type MediaModuleOptions } from './media/media.module.js';
import { RichTextModule } from './rich-text/rich-text.module.js';
import { I18nModule, type I18nModuleOptions } from './i18n/i18n.module.js';
import { ReferenceDataModule } from './reference-data/reference-data.module.js';
import { HealthController } from './health/health.controller.js';
import { IdentityModule } from './identity/identity.module.js';
import { McpModule, type McpOptions } from './mcp/mcp.module.js';
import {
  OrganizationsModule,
  type OrganizationsModuleOptions,
} from './organizations/organizations.module.js';
import { AuditLogModule, type AuditLogModuleOptions } from './audit-log/index.js';
import { AccessModule, AccessResolver, type OrgAccessEvaluator } from './access/index.js';
import { AllowAllEntitlements } from './entitlements/ports.js';
import { RolesModule } from './roles/roles.module.js';
import {
  DirectorySsoPolicy,
  MembersModule,
  sessionStepUp,
  type MembersModuleOptions,
} from './members/index.js';
import {
  EnvironmentsModule,
  type EnvironmentsModuleOptions,
} from './environments/environments.module.js';

@Module({})
export class AppModule implements OnApplicationShutdown {
  /**
   * `keys` turns on the environment API keys (F04.2) for the platform registry. A test with its
   * own registry leaves it out: the key operations belong to the platform registry only.
   */
  static register(
    config: GatewayConfig,
    options: GatewayOptions & {
      mcp?: McpOptions;
      organizations?: OrganizationsModuleOptions;
      /** Members, invitations, custom roles, security policy and ownership (F02.5–F02.9). */
      members?: Omit<MembersModuleOptions, 'access'>;
      access?: AccessResolver;
      /** F01 §8.12 organization access check (the platform builds it); `me.switch_organization` runs it. */
      orgAccess?: OrgAccessEvaluator;
      i18n?: I18nModuleOptions;
      /** Ports of the attribute module (F06) that other modules supply when they land; tests inject fakes. */
      attributes?: AttributesModuleOptions;
      media?: MediaModuleOptions;
      products?: ProductsModuleOptions;
      categories?: CategoriesModuleOptions;
      brands?: BrandsModuleOptions;
      merchandising?: MerchandisingModuleOptions;
      /** F20: the loyalty ports (customers, channels); tests inject fakes. */
      loyalty?: LoyaltyModuleOptions;
      /** F21: the content ports and the connection of the nightly SEO audit. */
      content?: ContentModuleConfig;
      customers?: CustomersModuleOptions;
      /** F19: the ports of the automation module (customer directory) and its job connection. */
      automations?: AutomationsModuleOptions;
      /** F19: the ports of the automation engine (audiences). */
      journeys?: JourneysModuleOptions;
      /** F19.19, F19.20: batch size of one-time emails and the job connection. */
      broadcasts?: BroadcastsModuleOptions;
      warehouses?: WarehousesModuleOptions;
      shipping?: ShippingModuleOptions;
      /** F30: handoff secret, nonce store, hosted checkout origin; tests inject fakes. */
      hostedCheckout?: HostedCheckoutModuleOptions;
      /** Ports of payments (F16): checkouts and orders (F15/F18), fraud connections; tests inject fakes. */
      payments?: PaymentsModuleConfig;
      webhooks?: WebhooksModuleOptions;
      /** F04.11: the sync extension client; by default it signs with the webhook vault and uses the webhook transport. */
      extensions?: Partial<SyncExtensionOptions>;
      /** F04.15: where `storefront_cache.purge` sends its tags; the CDN adapter. Defaults to none. */
      cachePurger?: CachePurger;
      apiKeys?: Pick<ApiKeysModuleOptions, 'jobsConnection' | 'notifier' | 'events' | 'stepUp'>;
      inventory?: InventoryModuleOptions;
      collections?: CollectionsModuleConfig;
      search?: SearchModuleConfig;
      discounts?: DiscountsModuleConfig;
      priceLists?: PriceListsModuleConfig;
      /** F12.5: the jobs connection of the exemption expiry job. */
      taxes?: TaxesModuleConfig;
      /** Ports of orders (F18): channel restriction, store numbering, clock; tests inject fakes. */
      orders?: OrdersModuleOptions;
      /** F15: ports of the checkout module (catalog, pricing steps, clock); tests inject fakes. */
      checkout?: CheckoutModuleOptions;
      integrations?: IntegrationsModuleConfig;
      auditLog?: AuditLogModuleOptions;
      /** F27: the ports of the layout module (preview keys and others). */
      layouts?: Partial<LayoutsDependencies>;
      /** Stores, environments and the provisioning engine (F02.13); the platform domain comes from `config`. */
      provisioning?: Omit<EnvironmentsModuleOptions, 'platformDomain' | 'access'>;
    } = {},
    keys?: ApiKeyOptions,
    dashboard: DashboardDirectory = databaseDirectory,
    auth?: AuthRuntime,
  ): DynamicModule {
    const withKeys = keys !== undefined && options.registry === undefined;
    const {
      mcp,
      organizations,
      members,
      access,
      orgAccess,
      provisioning,
      i18n,
      attributes: attributeOptions,
      media,
      products,
      categories,
      brands,
      merchandising,
      loyalty,
      content,
      customers,
      automations,
      journeys,
      broadcasts,
      warehouses,
      shipping,
      hostedCheckout,
      payments,
      webhooks,
      extensions,
      cachePurger,
      apiKeys,
      inventory: inventoryOptions,
      collections,
      search,
      discounts,
      priceLists,
      taxes,
      orders,
      checkout,
      integrations,
      auditLog,
      ...gatewayOptions
    } = options;
    const resolver = access ?? new AccessResolver(new AllowAllEntitlements());
    // F06 §5.13.11: what reference attributes may point at, answered by the owning modules.
    const attributes: AttributesModuleOptions = {
      assets: new MediaAttributeAssets(),
      targets: new EntityReferenceTargets(
        {
          product: productReferences,
          product_variant: variantReferences,
          category: categoryReferences,
          collection: collectionReferences,
          brand: brandReferences,
          page: pageReferences,
        },
        existingPageTypes,
      ),
      ...attributeOptions,
    };
    // F11.13: bundle availability follows the required components (F10 §8.3).
    const inventory: InventoryModuleOptions = {
      bundles: new F11BundleComponents(),
      ...inventoryOptions,
    };
    // F15.9: the checkout side of the F16 contracts, bound by CheckoutModule at start-up.
    const checkoutPayments = new CheckoutPaymentBridge();
    // F04.11: one client per process, so the circuit breakers and the response cache are shared.
    const extensionClient = new SyncExtensionClient({
      vault: resolveWebhookDependencies(webhooks).vault,
      ...(webhooks?.send ? { send: webhooks.send } : {}),
      ...(webhooks?.resolve ? { resolve: webhooks.resolve } : {}),
      ...extensions,
    });
    // F18 ↔ F16 (F18.3): one set of order dependencies, shared by the orders module and the
    // payment-status callback F16 calls after every transaction recompute. F18.15: the channel
    // risk app answers `order.assess_risk` through the extension framework.
    const orderDeps = resolveOrderDependencies({
      // F13.14: store credit and gift card refund destinations come from the discounts module.
      credits: new DiscountRefundCredits(),
      riskApps: new AppRiskExtensions(extensionClient),
      // F18.13: invoice apps answer `invoice.generate` through the same client.
      invoiceProviders: new AppInvoiceProviders(extensionClient),
      ...orders,
    });
    return {
      module: AppModule,
      imports: [
        GatewayModule.forRoot(config, gatewayOptions),
        ...(withKeys
          ? [
              ApiKeysModule.forRoot({
                keys,
                registry: platformRegistry,
                access: resolver,
                ...(gatewayOptions.environments
                  ? { environments: gatewayOptions.environments }
                  : {}),
                ...(auth === undefined ? {} : { stepUp: sessionStepUp(auth) }),
                ...apiKeys,
              }),
              DashboardModule.forRoot(dashboard),
            ]
          : []),
        // Reference data belongs to the platform registry only, like the key operations.
        ...(options.registry === undefined
          ? [
              ReferenceDataModule.forRoot({ channels: new DbChannelCountries() }),
              I18nModule.forRoot(i18n),
              StoreSettingsModule.forRoot({
                channels: new DbChannelCodes(),
                locales: new DbEnvironmentLocales(),
                sequences: new OrderNumberSequences(),
              }),
              ChannelsModule.forRoot({
                providers: new ChannelSettingsRegistry()
                  .register(new ChannelInventorySettingsProvider())
                  .register(new ChannelShippingProvider())
                  .register(
                    new ChannelPaymentSettingsProvider(resolvePaymentsDependencies(payments)),
                  )
                  .register(new ChannelTaxSettingsProvider({ providers: new NoTaxProviders() }))
                  .register(new ChannelOrderSettingsProvider())
                  .register(new ChannelCheckoutSettingsProvider())
                  .register(new ChannelDiscountsProvider()),
                assignments: channelWarehouseAssignments,
              }),
              LayoutsModule.forRoot({
                ...(auth === undefined ? {} : { stepUp: sessionStepUp(auth) }),
                ...options.layouts,
              }),
              LocalesModule.forRoot({
                swap: new DbDefaultLocaleSwap({ audit: new DatabaseAuditWriter() }),
              }),
              ExchangeRatesModule.forRoot(),
              TaxesModule.forRoot({}, taxes),
              TranslationsModule.forRoot(),
              StaffNotificationsModule.forRoot(),
              DashboardLayoutsModule,
              SavedViewsModule.forRoot(),
              AttributesModule.forRoot(attributes),
              MediaModule.forRoot(media),
              ProductsModule.forRoot({
                assignments: new DatabaseAttributeAssignments(
                  resolveAttributeDependencies(attributes),
                ),
                attributeFilters: new DatabaseAttributeFilters(),
                // F10.5: the storefront reads availability from the inventory engine.
                availability: new EngineStockAvailability(resolveInventoryDependencies(inventory)),
                // F13.4: the read path guard of promotion prices.
                promotionPrices: new DiscountPriceGuard(resolveDiscountDependencies(discounts)),
                ...products,
              }),
              // F21.5: category path changes become F21 redirects (BR-F08-12); tests may inject their own.
              CategoriesModule.forRoot({
                redirects: new ContentCategoryRedirects(resolveContentDependencies()),
                ...categories,
              }),
              BrandsModule.forRoot(brands),
              // F11.2/F11.7 (MVP): product relations and the recommendation read path.
              MerchandisingModule.forRoot({
                stock: new EngineStockAvailability(resolveInventoryDependencies(inventory)),
                ...merchandising,
              }),
              ContentModule.forRoot({
                productStock: new EngineProductStock(
                  new EngineStockAvailability(resolveInventoryDependencies(inventory)),
                ),
                attributes: new DatabaseAttributeAssignments(
                  resolveAttributeDependencies(attributes),
                ),
                ...(options.layouts?.previewKeys === undefined
                  ? {}
                  : { previewKeys: options.layouts.previewKeys }),
                ...content,
              }),
              // F20.1: loyalty program and members.
              LoyaltyModule.forRoot({
                // F20.11: invitations are emailed in-process through F19.
                invites: new F19ReferralInviteSender(resolveAutomationDependencies(automations)),
                ...loyalty,
              }),
              CustomersModule.forRoot({
                orders: new OrderHistoryOfF18(),
                // F14.10: what an export and an erasure cover. Shipments and downloads find a guest's
                // orders by the email the orders section removes, so they come first.
                personalData: [
                  shipmentData,
                  downloadData,
                  orderData,
                  checkoutData,
                  paymentData,
                  giftCardAndCreditData,
                  loyaltyData,
                  messagingData,
                  stockNotificationData,
                  searchData,
                  taxExemptionData,
                ],
                // F14.13: moderation apps answer `review.moderate` through the extension framework.
                reviewModeration: new AppReviewModeration(extensionClient),
                ...customers,
                // F14.12: verified purchases come from F18 order lines.
                reviewPurchases: customers?.reviewPurchases ?? new F18ReviewPurchases(),
              }),
              AutomationsModule.forRoot(automations),
              JourneysModule.forRoot(journeys),
              BroadcastsModule.forRoot(broadcasts),
              // B1A.10 (F22 subset) suggestions; F22.1 settings, synonyms, redirects, rules.
              // F22.3: index builds run on the worker's tick (jobs connection).
              SearchModule.forRoot(search),
              WarehousesModule.forRoot(warehouses),
              ShippingModule.forRoot({
                appCarriers: new AppCarrierExtensions(extensionClient),
                appMethods: new AppShippingExtensions(extensionClient),
                ...shipping,
              }),
              // F30: the customer token exchange of C-26 d runs on F14's shopper auth instance.
              HostedCheckoutModule.forRoot({
                tokens: new CustomerTokenExchange(resolveCustomerDependencies(customers)),
                ...hostedCheckout,
              }),
              ExtensionsModule.forRoot(extensionClient),
              DeveloperSettingsModule.forRoot(cachePurger ? { purger: cachePurger } : {}),
              DeveloperLogsModule.forRoot(),
              // F16 app gateways call their apps through the sync extension points (F04.11).
              PaymentsModule.forRoot({
                platformDomain: config.platformDomain,
                extensions: new AppPaymentExtensions(extensionClient),
                // F15 answers for checkouts, F18 for orders (F15.9).
                targets: new CheckoutAndOrderTargets(checkoutPayments, new OrderPaymentTargets()),
                statuses: new CheckoutAndOrderStatuses(
                  checkoutPayments,
                  new OrderPaymentStatuses(orderDeps),
                ),
                orderRefunds: new OrderGrantedRefunds(orderDeps),
                ...payments,
              }),
              WebhooksModule.forRoot(webhooks),
              InventoryModule.forRoot({
                // F10.12: back-in-stock messages and consent go through F19.
                backInStock: new F19BackInStockSender(resolveAutomationDependencies(automations)),
                ...inventory,
              }),
              CollectionsModule.forRoot(collections),
              DiscountsModule.forRoot({
                // F13.13: gift card codes are emailed in-process through F19.
                giftCardMailer: new F19GiftCardMailer(resolveAutomationDependencies(automations)),
                ...discounts,
              }),
              PriceListsModule.forRoot(priceLists),
              OrdersModule.forRoot({
                ...orderDeps,
                ...(orders?.jobsConnection && { jobsConnection: orders.jobsConnection }),
              }),
              CheckoutModule.forRoot({
                orders: new OrderFromCheckout(orderDeps),
                paymentBridge: checkoutPayments,
                ...checkout,
              }),
              IntegrationsModule.forRoot({
                references: new CarrierConnectionReferences(),
                ...integrations,
              }),
              RichTextModule.forRoot(),
              OrganizationsModule.forRoot({ access: resolver, ...organizations }),
              RolesModule.forRoot(),
              MembersModule.forRoot({
                access: resolver,
                ...(auth === undefined
                  ? {}
                  : {
                      mailer: auth.mailer,
                      stepUp: sessionStepUp(auth),
                      sso: new DirectorySsoPolicy(auth.sso),
                    }),
                ...members,
              }),
              EnvironmentsModule.forRoot({
                platformDomain: config.platformDomain,
                access: resolver,
                ...provisioning,
              }),
              AccessModule.forRoot(resolver),
              AuditLogModule.forRoot(resolver, {
                ...(auth?.mailer ? { mailer: auth.mailer } : {}),
                ...auditLog,
              }),
            ]
          : []),
        ...(auth === undefined ? [] : [IdentityModule.forRoot(auth, orgAccess)]),
        // The MCP server generates its tools from the platform registry.
        ...(options.registry === undefined ? [McpModule.forRoot(mcp)] : []),
      ],
      controllers: [HealthController],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await closeDatabase();
  }
}
