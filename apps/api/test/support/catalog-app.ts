import 'reflect-metadata';
import { encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { OperationHandlers } from '../../src/gateway/handlers.js';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../../src/api-keys/token.js';
import { createApp } from '../../src/app.js';
import type { CheckoutModuleOptions } from '../../src/checkout/ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../../src/gateway/ports.js';
import type { CategoriesModuleOptions } from '../../src/categories/categories.module.js';
import type { ProductsModuleOptions } from '../../src/products/products.module.js';
import type { AutomationsModuleOptions } from '../../src/automations/ports.js';
import type { BroadcastsModuleOptions } from '../../src/broadcasts/broadcasts.module.js';
import type { JourneysModuleOptions } from '../../src/journeys/journeys.module.js';
import type { IntegrationsModuleConfig } from '../../src/integrations/integrations.module.js';
import type { MediaModuleOptions } from '../../src/media/media.module.js';
import type { WarehousesModuleOptions } from '../../src/warehouses/ports.js';
import type { InventoryModuleOptions } from '../../src/inventory/ports.js';
import type { ShippingModuleOptions } from '../../src/shipping/ports.js';
import type { PaymentsModuleOptions } from '../../src/payments/ports.js';
import type { TaxesModuleConfig } from '../../src/taxes/taxes.module.js';
import type { PriceListsModuleConfig } from '../../src/price-lists/price-lists.module.js';
import type { WebhooksModuleOptions } from '../../src/webhooks/ports.js';
import type { SyncExtensionOptions } from '../../src/extensions/client.js';
import type { CachePurger } from '@commerce/events';
import type { CustomersModuleOptions } from '../../src/customers/ports.js';
import type { MerchandisingModuleOptions } from '../../src/merchandising/ports.js';
import type { OrdersModuleOptions } from '../../src/orders/ports.js';
import type { DiscountsModuleConfig } from '../../src/discounts/discounts.module.js';

export type Json = Record<string, unknown>;
export type ApiResult = { status: number; body: Json };

/**
 * A running API with one organization, store and environment, for the catalog tests (F07):
 * `call`, `seedKey`, `inEnvironment` and the helpers to create attributes and product types.
 */
export type CatalogApp = Awaited<ReturnType<typeof startCatalogApp>>;

export async function startCatalogApp(options: {
  slug: string;
  products?: ProductsModuleOptions;
  categories?: CategoriesModuleOptions;
  warehouses?: WarehousesModuleOptions;
  inventory?: InventoryModuleOptions;
  shipping?: ShippingModuleOptions;
  payments?: PaymentsModuleOptions;
  /** F12: ports of the price list module (catalogue promotions, Omnibus per audience). */
  priceLists?: PriceListsModuleConfig;
  taxes?: TaxesModuleConfig;
  webhooks?: WebhooksModuleOptions;
  /** F04.11: the sync extension client's clock and transport. */
  extensions?: Partial<SyncExtensionOptions>;
  /** F04.15: records `storefront_cache.purge`. */
  cachePurger?: CachePurger;
  media?: MediaModuleOptions;
  /** F14: ports of the customer module (abuse counters, breach check, clock). */
  customers?: CustomersModuleOptions;
  /** F18: ports of the orders module (store numbering, clock). */
  orders?: OrdersModuleOptions;
  /** F13: ports of the discounts module (customers, clock, …). */
  discounts?: DiscountsModuleConfig;
  /** F24: ports of the integrations framework (adapters, entitlements, clock); the catalog is always seeded. */
  integrations?: IntegrationsModuleConfig;
  /** F15: ports of the checkout module (catalog, pricing steps, clock). */
  checkout?: CheckoutModuleOptions;
  /** F19: ports of the automation module (DNS, providers, clock). */
  automations?: AutomationsModuleOptions;
  /** F19: ports of the automation engine (audiences). */
  journeys?: JourneysModuleOptions;
  broadcasts?: BroadcastsModuleOptions;
  /** The environment kind; default `production`. */
  kind?: ResolvedEnvironment['kind'];
  /** F11: ports of the merchandising module (purchases, stock). */
  merchandising?: MerchandisingModuleOptions;
  attributes?: Parameters<typeof createApp>[1] extends infer O
    ? O extends { attributes?: infer A }
      ? A
      : never
    : never;
}) {
  const orgId = newId();
  const storeId = newId();
  const env: ResolvedEnvironment = {
    id: newId(),
    organizationId: orgId,
    storeId,
    kind: options.kind ?? 'production',
    status: 'active',
  };
  const environments: EnvironmentResolver = {
    byHost: (host) => Promise.resolve(host === '127.0.0.1' ? env : null),
    byId: (id) => Promise.resolve(id === env.id ? env : null),
  };
  const database: TestDatabase = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: `${options.slug}-org`,
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: options.kind ?? 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  const unlimited = {
    take: () =>
      Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
  };
  const app: NestFastifyApplication = await createApp(
    { logLevel: process.env['TEST_LOG'] ? 'error' : 'silent', platformDomain: 'example.test' },
    {
      environments,
      rateLimitStore: unlimited,
      ...(options.products ? { products: options.products } : {}),
      ...(options.categories ? { categories: options.categories } : {}),
      ...(options.warehouses ? { warehouses: options.warehouses } : {}),
      ...(options.inventory ? { inventory: options.inventory } : {}),
      ...(options.shipping ? { shipping: options.shipping } : {}),
      ...(options.payments ? { payments: options.payments } : {}),
      ...(options.priceLists ? { priceLists: options.priceLists } : {}),
      ...(options.taxes ? { taxes: options.taxes } : {}),
      ...(options.webhooks ? { webhooks: options.webhooks } : {}),
      ...(options.extensions ? { extensions: options.extensions } : {}),
      ...(options.cachePurger ? { cachePurger: options.cachePurger } : {}),
      ...(options.media ? { media: options.media } : {}),
      ...(options.customers ? { customers: options.customers } : {}),
      ...(options.orders ? { orders: options.orders } : {}),
      ...(options.merchandising ? { merchandising: options.merchandising } : {}),
      ...(options.checkout ? { checkout: options.checkout } : {}),
      ...(options.discounts ? { discounts: options.discounts } : {}),
      integrations: { seedCatalog: true, ...options.integrations },
      ...(options.attributes ? { attributes: options.attributes } : {}),
      ...(options.automations ? { automations: options.automations } : {}),
      ...(options.journeys ? { journeys: options.journeys } : {}),
      ...(options.broadcasts ? { broadcasts: options.broadcasts } : {}),
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });

  const inEnvironment = <T>(fn: () => Promise<T>) =>
    runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

  let keySequence = 0;
  async function seedKey(permissions: string[], channelIds?: string[]): Promise<string> {
    const kind: EnvironmentKeyKind = 'restricted';
    const generated = generateToken(kind, 'live');
    await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.insert(schema.apiKey).values({
        id: newId(),
        organization_id: orgId,
        store_id: storeId,
        environment_id: env.id,
        kind,
        mode: 'live',
        name: `seed ${String(++keySequence)} ${permissions[0] ?? ''}`.slice(0, 100),
        token_prefix: generated.prefix as 'sk_live_',
        token_hint: generated.hint,
        secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
        hash_key_id: 'v1',
        permissions,
        ...(channelIds ? { channel_ids: channelIds } : {}),
      }),
    );
    return generated.token;
  }

  /** A channel row; returns its uuid and its public id. */
  async function seedChannel(code: string, currency: string) {
    await inEnvironment(() =>
      db
        .insert(schema.environmentLocale)
        .values({ locale: 'en', sort_order: 0 })
        .onConflictDoNothing(),
    );
    const [row] = await inEnvironment(() =>
      db
        .insert(schema.channel)
        .values({
          environment_id: env.id,
          name: code,
          slug: code.toLowerCase(),
          code,
          currency_code: currency,
          default_country: 'PL',
          default_locale: 'en',
        })
        .returning({ id: schema.channel.id }),
    );
    const id = (row as { id: string }).id;
    return { uuid: id, id: encodePublicId('chn', id) };
  }

  async function call(
    token: string | undefined,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    body?: Json,
    surface: 'admin' | 'storefront' = 'admin',
  ): Promise<ApiResult> {
    const response = await app.inject({
      method,
      url: `/${surface}/api${url}`,
      remoteAddress: '203.0.113.9',
      headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { payload: body } : {}),
    });
    return { status: response.statusCode, body: response.json<Json>() };
  }

  /** Oldest first (ids are UUIDv7); `subjectId` keeps tests with many subjects from reading them all. */
  const eventsOf = (type: string, subjectId?: string) =>
    inEnvironment(() =>
      db
        .select()
        .from(schema.domainEvent)
        .where(
          subjectId === undefined
            ? sql`${schema.domainEvent.type} = ${type}`
            : sql`${schema.domainEvent.type} = ${type} and ${schema.domainEvent.subject_id} = ${subjectId}`,
        )
        .orderBy(schema.domainEvent.id),
    );

  return {
    env,
    orgId,
    app,
    database,
    call,
    seedKey,
    /** The operation handlers, for jobs that run operations in-process. */
    handlers: app.get(OperationHandlers),
    seedChannel,
    inEnvironment,
    eventsOf,
    async stop() {
      await app.close().catch(() => undefined);
      await closeDatabase().catch(() => undefined);
      await database.stop();
    },
  };
}

export const errorOf = (result: ApiResult) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[] | undefined)?.[0];
export const errorsOf = (result: ApiResult) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[] | undefined) ?? [];

let counter = 0;
/** A unique name, so tests do not collide on slugs. */
export const uniqueName = (base: string) => `${base} ${String((counter += 1))}`;
