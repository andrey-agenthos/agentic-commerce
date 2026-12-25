import {
  createAuthRuntime,
  HibpBreachChecker,
  createShopperAuth,
  ResilientAbuseStore,
  TurnstileCaptchaVerifier,
  type AuthRuntime,
} from '@commerce/auth';
import { newRequestId, registry as platformRegistry } from '@commerce/contracts';
import { createRedis } from '@commerce/events';
import { Redis } from 'ioredis';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { ApiKeyAuthenticator } from './api-keys/authenticator.js';
import { PersonalTokenAuthenticator } from './api-keys/personal-token-authenticator.js';
import { registryPermissionCatalog } from './api-keys/ports.js';
import { DEVELOPMENT_API_KEY_PEPPER, DEVELOPMENT_CURSOR_KEY, type ApiConfig } from './config.js';
import { DerivedPreviewKeys } from './layouts/preview.js';
import type { LayoutsDependencies } from './layouts/ports.js';
import { ApiExceptionFilter, type ErrorLocalizer } from './gateway/errors.js';
import { ERROR_LOCALIZER } from './gateway/tokens.js';
import { Gateway } from './gateway/gateway.js';
import type { GatewayOptions } from './gateway/gateway.module.js';
import { RedisAbuseStore } from './identity/redis-abuse-store.js';
import { OutboxDomainEvents } from './identity/domain-events.js';
import { RedisOrgActivityStore } from './identity/redis-org-activity.js';
import { SessionAuthenticator } from './identity/session-authenticator.js';
import { randomBytes } from 'node:crypto';
import { RedisRateLimitStore } from './gateway/rate-limit.js';
import { McpEndpoint } from './mcp/endpoint.js';
import type { McpOptions } from './mcp/mcp.module.js';
import type { ApiKeysModuleOptions } from './api-keys/api-keys.module.js';
import type { MembersModuleOptions } from './members/index.js';
import {
  AccessResolver,
  OrgAccessEvaluator,
  OrganizationContextAuthenticator,
} from './access/index.js';
import { AllowAllEntitlements } from './entitlements/ports.js';
import { FileCatalogStorage } from './i18n/catalog-storage.js';
import type { I18nModuleOptions } from './i18n/i18n.module.js';
import type { MediaModuleOptions } from './media/media.module.js';
import { FileMediaStorage } from './media/storage.fs.js';
import type { AuditLogModuleOptions } from './audit-log/index.js';
import type { BrandsModuleOptions } from './brands/ports.js';
import type { CategoriesModuleOptions } from './categories/categories.module.js';
import type { CollectionsModuleConfig } from './collections/collections.module.js';
import type { SearchModuleConfig } from './search/search.module.js';
import type { InventoryModuleOptions } from './inventory/ports.js';
import type { DiscountsModuleConfig } from './discounts/discounts.module.js';
import { DerivedGiftCardKeys } from './discounts/gift-card-codes.js';
import type { PriceListsModuleConfig } from './price-lists/price-lists.module.js';
import type { TaxesModuleConfig } from './taxes/taxes.module.js';
import type { IntegrationsModuleConfig } from './integrations/integrations.module.js';
import { RedisHandoffNonces } from './hosted-checkout/handoff.js';
import type { HostedCheckoutModuleOptions } from './hosted-checkout/ports.js';
import type { OrdersModuleOptions } from './orders/ports.js';
import type { ShippingModuleOptions } from './shipping/ports.js';
import type { PaymentsModuleConfig } from './payments/payments.module.js';
import { PaymentWebhooks, registerPaymentWebhookRoute } from './payments/webhooks.js';
import { MessagingDelivery } from './automations/delivery.js';
import type { ProductsModuleOptions } from './products/products.module.js';
import type { CustomersModuleOptions } from './customers/ports.js';
import type { AutomationsModuleOptions } from './automations/ports.js';
import type { BroadcastsModuleOptions } from './broadcasts/broadcasts.module.js';
import type { JourneysModuleOptions } from './journeys/journeys.module.js';
import type { OrganizationsModuleOptions } from './organizations/organizations.module.js';
import { DatabaseEnvironmentResolver } from './environments/resolver.js';
import type { EnvironmentsModuleOptions } from './environments/environments.module.js';
import type { AttributesModuleOptions } from './attributes/attributes.module.js';
import type { SyncExtensionOptions } from './extensions/client.js';
import type { CachePurger } from '@commerce/events';
import type { CheckoutModuleOptions } from './checkout/ports.js';
import type { ContentModuleConfig } from './content/content.module.js';
import type { LoyaltyModuleOptions } from './loyalty/ports.js';
import type { MerchandisingModuleOptions } from './merchandising/ports.js';

/** JSON bodies are capped at 1 MB; file uploads go through F09 upload sessions (BR-F04-50). */
export const BODY_LIMIT_BYTES = 1_048_576;

/**
 * Builds the Nest application on Fastify without listening, so tests can use `inject`.
 * The gateway (F04.1) owns request ids, the error envelope and every registry route.
 */
export async function createApp(
  config: Pick<ApiConfig, 'logLevel' | 'platformDomain'> &
    Partial<
      Pick<
        ApiConfig,
        | 'cursorSigningKey'
        | 'previewSigningKey'
        | 'hostedCheckoutUrl'
        | 'apiKeyPepper'
        | 'giftCardSecretKey'
        | 'dashboardOrigins'
        | 'redisUrl'
        | 'auth'
        | 'turnstileSecretKey'
        | 'hibpEnabled'
        | 'smsMfaEnabled'
        | 'webauthn'
        | 'i18n'
        | 'provisioningPollMs'
        | 'mediaPipelineIntervalMs'
        | 'mediaStorageDir'
      >
    >,
  options: GatewayOptions & {
    authRuntime?: AuthRuntime;
    mcp?: McpOptions;
    organizations?: OrganizationsModuleOptions;
    /** F02.5–F02.9: mailer, step-up, MFA and SSO ports of the member module; tests inject fakes. */
    members?: Omit<MembersModuleOptions, 'access'>;
    /** F04.3: the key sweeper's notifier and events (tests inject fakes). */
    apiKeys?: Pick<ApiKeysModuleOptions, 'jobsConnection' | 'notifier' | 'events' | 'stepUp'>;
    access?: AccessResolver;
    /** Where UI catalogs are read from; defaults to the configuration, else English sources only. */
    i18n?: I18nModuleOptions;
    /** F09: the object store, plan limits and pipeline behind the media library; tests bring their own. */
    media?: MediaModuleOptions;
    provisioning?: Omit<EnvironmentsModuleOptions, 'platformDomain' | 'access'>;
    /** Ports of the attribute module (F06) that other modules supply when they land; tests inject fakes. */
    attributes?: AttributesModuleOptions;
    /** F07: the ports of the product module (settings, assignments); tests inject fakes. */
    products?: ProductsModuleOptions;
    /** F14: the ports of the customer module (shopper auth, abuse counters, breach check); tests inject fakes. */
    customers?: CustomersModuleOptions;
    /** F19: the ports of the automation module and the Redis connection of its backfill job. */
    automations?: AutomationsModuleOptions;
    journeys?: JourneysModuleOptions;
    broadcasts?: BroadcastsModuleOptions;
    /** F08: the ports of the category module (redirects, references, bulk operations); tests inject fakes. */
    categories?: CategoriesModuleOptions;
    /** F08: the ports of the brand and tag module; tests inject fakes. */
    brands?: BrandsModuleOptions;
    /** F08: the ports of the collection module and the Redis connection of its scheduled jobs. */
    collections?: CollectionsModuleConfig;
    /** F22.3: index build ports (engine, clock) and the jobs connection. */
    search?: SearchModuleConfig;
    /** F10: the ports of the inventory module (zones, bundles, commitments) and its job connection. */
    inventory?: InventoryModuleOptions;
    /** F13: the ports of the discount module and the Redis connection of its scheduled jobs. */
    discounts?: DiscountsModuleConfig;
    /** F12: the ports of the price list module and the Redis connection of its scheduler. */
    priceLists?: PriceListsModuleConfig;
    taxes?: TaxesModuleConfig;
    /** F15: the ports of the checkout module (catalog, pricing steps, clock); tests inject fakes. */
    checkout?: CheckoutModuleOptions;
    /** F20: the loyalty ports and the Redis connection of its points job. */
    loyalty?: LoyaltyModuleOptions;
    /** F21: the content ports and the Redis connection of the nightly SEO audit. */
    content?: ContentModuleConfig;
    /** F11: the merchandising ports and the Redis connection of its rules job (F11.4). */
    merchandising?: MerchandisingModuleOptions;
    /** F24: the ports of the integrations framework (vault, entitlements, adapters) and the Redis connection of its health scan. */
    integrations?: IntegrationsModuleConfig;
    /** F16: the ports of payments and the Redis connection of its webhook inbox and status poll. */
    payments?: PaymentsModuleConfig;
    /** F18: the ports of the orders module and the Redis connection of its unpaid order job. */
    orders?: OrdersModuleOptions;
    /** F17: shipping ports; the Redis connection of the tracking poll job (F17.11). */
    shipping?: ShippingModuleOptions;
    /** F30: handoff secret, nonce store and the hosted checkout origin; tests inject fakes. */
    hostedCheckout?: Partial<HostedCheckoutModuleOptions>;
    /** F02.11: the retention, export storage and mailer behind the audit log screen; tests inject fakes. */
    auditLog?: AuditLogModuleOptions;
    /** F27: the ports of the layout module (references, assets, preview keys); tests inject fakes. */
    layouts?: Partial<LayoutsDependencies>;
    /** F04.11: the sync extension client's transport and clock; tests inject fakes. */
    extensions?: Partial<SyncExtensionOptions>;
    /** F04.15: the CDN purge adapter of `storefront_cache.purge`; tests inject a recorder. */
    cachePurger?: CachePurger;
  } = {},
): Promise<NestFastifyApplication> {
  const keys = {
    pepper: config.apiKeyPepper ?? { id: 'v1', secret: DEVELOPMENT_API_KEY_PEPPER },
    dashboardOrigins: config.dashboardOrigins ?? [],
  };
  const platform = options.registry === undefined;
  // Buckets are shared by every API instance through Redis; without it they live in this process.
  const redis = config.redisUrl ? new Redis(config.redisUrl, { maxRetriesPerRequest: 1 }) : null;
  // The identity operations belong to the platform registry; a test registry has none of them.
  const auth = platform
    ? (options.authRuntime ??
      createAuthRuntime({
        // Without configuration (tests, bare local runs) the secret is ephemeral: sessions die with the process.
        secret: config.auth?.secret ?? randomBytes(32).toString('hex'),
        apiBaseUrl: config.auth?.apiBaseUrl ?? `http://${config.platformDomain}`,
        dashboardBaseUrl: config.auth?.dashboardBaseUrl ?? 'http://localhost:5173',
        secureCookies: config.auth?.secureCookies ?? false,
        allowedOrigins: config.auth?.allowedOrigins ?? ['http://localhost:5173'],
        // Abuse counters (F01.2) share Redis with the rate limits; a Redis outage must not stop
        // sign-in, so the store falls back to stricter in-process limits (F01 §14).
        ...(redis && {
          abuseStore: new ResilientAbuseStore(new RedisAbuseStore(redis), (error) => {
            console.error('abuse store unavailable, using in-process limits', error);
          }),
        }),
        ...(config.turnstileSecretKey && {
          captcha: new TurnstileCaptchaVerifier(config.turnstileSecretKey),
        }),
        ...(config.hibpEnabled && { breachChecker: new HibpBreachChecker() }),
        events: new OutboxDomainEvents(),
        smsMfaEnabled: config.smsMfaEnabled ?? false,
        ...(config.webauthn && { webauthn: config.webauthn }),
        ...(redis && { orgActivity: new RedisOrgActivityStore(redis) }),
      }))
    : undefined;
  // A dashboard session cookie authenticates first; every other request falls through to the
  // environment API keys (F04.2). A test can supply its own authenticator.
  const accessResolver = options.access ?? new AccessResolver(new AllowAllEntitlements());
  // F01 §8.12: the organization's IP, SSO, MFA and session policies, checked after the membership.
  const orgAccess =
    platform && auth ? new OrgAccessEvaluator(auth, new AllowAllEntitlements()) : undefined;
  if (orgAccess)
    accessResolver.onInvalidate((organizationId) => {
      orgAccess.invalidate(organizationId);
    });
  const authenticator =
    options.authenticator ??
    (platform && auth
      ? new OrganizationContextAuthenticator(
          new SessionAuthenticator(
            auth,
            // F04.4: a `upt_` token is a user acting through a token; the rest are API keys.
            new PersonalTokenAuthenticator(
              new ApiKeyAuthenticator(keys, registryPermissionCatalog(platformRegistry)),
              keys,
            ),
          ),
          accessResolver,
          options.environments ?? new DatabaseEnvironmentResolver(config.platformDomain),
          orgAccess,
        )
      : undefined);
  // BullMQ needs its own connection (blocking commands, no per-request retry limit). It carries the
  // jobs the worker schedules and this process runs (members.sweep).
  const jobsRedis = platform && config.redisUrl ? createRedis(config.redisUrl) : null;
  const rateLimitStore =
    options.rateLimitStore ?? (redis ? new RedisRateLimitStore(redis) : undefined);
  const gatewayBase: GatewayOptions = { ...options };
  // F09.3: the ingestion pipeline runs in this process at the configured interval; a test that
  // brings its own media options or config without the interval drives the runners itself.
  const configuredMedia: MediaModuleOptions = {
    ...(config.mediaPipelineIntervalMs !== undefined &&
      config.mediaPipelineIntervalMs > 0 && { pipelineIntervalMs: config.mediaPipelineIntervalMs }),
    ...(config.mediaStorageDir !== undefined && {
      storage: new FileMediaStorage(config.mediaStorageDir),
    }),
  };
  const mediaOptions: MediaModuleOptions | undefined =
    Object.keys(configuredMedia).length > 0
      ? { ...configuredMedia, ...options.media }
      : options.media;
  delete (gatewayBase as { authRuntime?: AuthRuntime }).authRuntime;
  const gatewayOptions: GatewayOptions & {
    mcp?: McpOptions;
    organizations?: OrganizationsModuleOptions;
    members?: Omit<MembersModuleOptions, 'access'>;
    /** F04.3: the key sweeper's notifier and events (tests inject fakes). */
    apiKeys?: Pick<ApiKeysModuleOptions, 'jobsConnection' | 'notifier' | 'events' | 'stepUp'>;
    access?: AccessResolver;
    orgAccess?: OrgAccessEvaluator;
    i18n?: I18nModuleOptions;
    /** F09: the object store, plan limits and pipeline behind the media library; tests bring their own. */
    media?: MediaModuleOptions;
    provisioning?: Omit<EnvironmentsModuleOptions, 'platformDomain' | 'access'>;
    attributes?: AttributesModuleOptions;
    products?: ProductsModuleOptions;
    customers?: CustomersModuleOptions;
    /** F19: the ports of the automation module and the Redis connection of its backfill job. */
    automations?: AutomationsModuleOptions;
    journeys?: JourneysModuleOptions;
    broadcasts?: BroadcastsModuleOptions;
    categories?: CategoriesModuleOptions;
    /** F08: the ports of the brand and tag module; tests inject fakes. */
    brands?: BrandsModuleOptions;
    /** F08: the ports of the collection module and the Redis connection of its scheduled jobs. */
    collections?: CollectionsModuleConfig;
    /** F22.3: index build ports (engine, clock) and the jobs connection. */
    search?: SearchModuleConfig;
    /** F13: the ports of the discount module and the Redis connection of its scheduled jobs. */
    discounts?: DiscountsModuleConfig;
    /** F12: the ports of the price list module and the Redis connection of its scheduler. */
    priceLists?: PriceListsModuleConfig;
    taxes?: TaxesModuleConfig;
    /** F15: the ports of the checkout module (catalog, pricing steps, clock); tests inject fakes. */
    checkout?: CheckoutModuleOptions;
    /** F20: the loyalty ports and the Redis connection of its points job. */
    loyalty?: LoyaltyModuleOptions;
    /** F21: the content ports and the Redis connection of the nightly SEO audit. */
    content?: ContentModuleConfig;
    /** F11: the merchandising ports and the Redis connection of its rules job (F11.4). */
    merchandising?: MerchandisingModuleOptions;
    /** F24: the ports of the integrations framework (vault, entitlements, adapters) and the Redis connection of its health scan. */
    integrations?: IntegrationsModuleConfig;
    /** F16: the ports of payments and the Redis connection of its webhook inbox and status poll. */
    payments?: PaymentsModuleConfig;
    /** F18: the ports of the orders module and the Redis connection of its unpaid order job. */
    orders?: OrdersModuleOptions;
    /** F17: shipping ports; the Redis connection of the tracking poll job (F17.11). */
    shipping?: ShippingModuleOptions;
    /** F30: handoff secret, nonce store and the hosted checkout origin. */
    hostedCheckout?: HostedCheckoutModuleOptions;
    auditLog?: AuditLogModuleOptions;
    layouts?: Partial<LayoutsDependencies>;
    extensions?: Partial<SyncExtensionOptions>;
    cachePurger?: CachePurger;
  } = {
    ...gatewayBase,
    ...(mediaOptions && { media: mediaOptions }),
    ...((config.previewSigningKey !== undefined || options.layouts !== undefined) && {
      layouts: {
        ...(config.previewSigningKey !== undefined && {
          previewKeys: new DerivedPreviewKeys(config.previewSigningKey),
        }),
        ...options.layouts,
      },
    }),
    access: accessResolver,
    ...(orgAccess && { orgAccess }),
    // F14.3: one shopper Better Auth instance per process (06 AT-01); its counters share Redis
    // with the staff limits and fall back to in-process limits when Redis is down.
    customers: {
      shopperAuth: createShopperAuth({
        secret: config.auth?.secret ?? randomBytes(32).toString('hex'),
        baseUrl: config.auth?.apiBaseUrl ?? `http://${config.platformDomain}`,
      }),
      ...(redis && {
        abuse: new ResilientAbuseStore(new RedisAbuseStore(redis), (error) => {
          console.error('abuse store unavailable, using in-process limits', error);
        }),
      }),
      ...(config.hibpEnabled && { breach: new HibpBreachChecker() }),
      ...(jobsRedis && { jobsConnection: jobsRedis }),
      ...options.customers,
    },
    ...(options.i18n === undefined && config.i18n !== undefined
      ? {
          i18n: {
            storage: new FileCatalogStorage(config.i18n.catalogDir, config.i18n.catalogBaseUrl),
            version: config.i18n.version,
          },
        }
      : {}),
    // F02.13: the platform finds environments in the database; a test with its own registry brings its own.
    ...(platform && options.environments === undefined
      ? { environments: new DatabaseEnvironmentResolver(config.platformDomain) }
      : {}),
    ...(platform
      ? {
          provisioning: {
            ...(config.provisioningPollMs ? { pollMs: config.provisioningPollMs } : {}),
            ...options.provisioning,
          },
        }
      : {}),
    ...(authenticator && { authenticator }),
    ...(rateLimitStore && { rateLimitStore }),
    // F13.12: the gift card code keys (the jobs block below repeats them next to its connection).
    ...(config.giftCardSecretKey !== undefined && {
      discounts: {
        giftCardKeys: new DerivedGiftCardKeys(config.giftCardSecretKey),
        ...options.discounts,
      },
    }),
    ...(jobsRedis && {
      apiKeys: { jobsConnection: jobsRedis, ...options.apiKeys },
      members: { jobsConnection: jobsRedis, ...options.members },
      collections: { jobsConnection: jobsRedis, ...options.collections },
      search: { jobsConnection: jobsRedis, ...options.search },
      discounts: {
        jobsConnection: jobsRedis,
        ...(config.giftCardSecretKey !== undefined && {
          giftCardKeys: new DerivedGiftCardKeys(config.giftCardSecretKey),
        }),
        // F13.10 code attempt limits share Redis with the other abuse counters.
        ...(redis && {
          abuse: new ResilientAbuseStore(new RedisAbuseStore(redis), (error) => {
            console.error('abuse store unavailable, using in-process limits', error);
          }),
        }),
        ...options.discounts,
      },
      priceLists: { jobsConnection: jobsRedis, ...options.priceLists },
      taxes: { jobsConnection: jobsRedis, ...options.taxes },
      integrations: { jobsConnection: jobsRedis, ...options.integrations },
      payments: { jobsConnection: jobsRedis, ...options.payments },
      media: { jobsConnection: jobsRedis, ...mediaOptions },
      inventory: { jobsConnection: jobsRedis, ...options.inventory },
      automations: { jobsConnection: jobsRedis, ...options.automations },
      journeys: { jobsConnection: jobsRedis, ...options.journeys },
      broadcasts: { jobsConnection: jobsRedis, ...options.broadcasts },
      orders: { jobsConnection: jobsRedis, ...options.orders },
      shipping: { jobsConnection: jobsRedis, ...options.shipping },
      checkout: { jobsConnection: jobsRedis, ...options.checkout },
      loyalty: { jobsConnection: jobsRedis, ...options.loyalty },
      merchandising: { jobsConnection: jobsRedis, ...options.merchandising },
      content: { jobsConnection: jobsRedis, ...options.content },
    }),
    hostedCheckout: {
      // §8.3: handoff keys derive from the platform's signing key; nonces are shared in Redis.
      secret: config.cursorSigningKey ?? DEVELOPMENT_CURSOR_KEY,
      ...(redis && { nonces: new RedisHandoffNonces(redis) }),
      ...(config.hostedCheckoutUrl !== undefined && { platformUrl: config.hostedCheckoutUrl }),
      ...options.hostedCheckout,
    },
  };
  const silent = config.logLevel === 'silent';
  const documentationBaseUrl = `https://docs.${config.platformDomain}`;
  const adapter = new FastifyAdapter({
    logger: silent ? false : { level: config.logLevel },
    // Our own ids (BR-F04-40); a client's X-Request-Id never becomes the request id.
    genReqId: () => newRequestId(),
    requestIdHeader: false,
    bodyLimit: BODY_LIMIT_BYTES,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(
      {
        platformDomain: config.platformDomain,
        documentationBaseUrl,
        cursorSigningKey: config.cursorSigningKey ?? DEVELOPMENT_CURSOR_KEY,
      },
      gatewayOptions,
      keys,
      undefined,
      auth,
    ),
    adapter,
    { logger: silent ? false : ['fatal', 'error', 'warn', 'log'] },
  );
  app.useGlobalFilters(new ApiExceptionFilter(documentationBaseUrl, errorLocalizer(app)));
  app.get(Gateway).register(adapter.getInstance());
  if (platform) app.get(McpEndpoint).register(adapter.getInstance());
  const paymentWebhooks = optional(app, PaymentWebhooks);
  if (paymentWebhooks) registerPaymentWebhookRoute(adapter.getInstance(), paymentWebhooks);
  optional(app, MessagingDelivery)?.register(adapter.getInstance());
  if (redis)
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onClose', () => void redis.quit());
  if (jobsRedis)
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onClose', () => void jobsRedis.quit());
  app.enableShutdownHooks();
  return app;
}

function optional<T>(
  app: NestFastifyApplication,
  token: new (...args: never[]) => T,
): T | undefined {
  try {
    return app.get(token, { strict: false });
  } catch {
    return undefined;
  }
}

/** The localizer exists only where the platform registry (and with it the i18n module) is served. */
function errorLocalizer(app: NestFastifyApplication): ErrorLocalizer | undefined {
  try {
    return app.get<ErrorLocalizer>(ERROR_LOCALIZER, { strict: false });
  } catch {
    return undefined;
  }
}
