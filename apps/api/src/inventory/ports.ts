import {
  encodePublicId,
  InventorySyncSettingsSchema,
  type AvailabilityDestination,
  type InventorySyncSettings,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { Redis } from 'ioredis';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { ShippingZoneCoverage } from '../shipping/coverage.js';
import { DbStockCommitments } from './commitments.js';

// Ports of the inventory module (F10.2, F10.3). Modules that do not exist yet plug in through them.

export interface InventoryReferences {
  /**
   * The currency stock costs are kept in (F22 `analytics_settings.reporting_currency`, §8.16, open
   * question 8). Null when none is known; the caller then must name the currency itself.
   */
  reportingCurrency(): Promise<string | null>;
}

/** F22 is not built: the currency of the default channel, else of the oldest channel. */
export class DbInventoryReferences implements InventoryReferences {
  async reportingCurrency(): Promise<string | null> {
    const rows = await db
      .select({ currency: schema.channel.currency_code })
      .from(schema.channel)
      .orderBy(sql`${schema.channel.is_default} desc, ${schema.channel.created_at} asc`)
      .limit(1);
    return rows[0]?.currency ?? null;
  }
}

// ---------------------------------------------------------------------------------------------
// Availability engine ports (F10.5): what the engine reads of modules that are not built yet.

/** The warehouses of the shipping zones that cover a destination (F17 `zones_covering`). */
export type ZoneMatch = { zoneIds: string[]; warehouseIds: ReadonlySet<string> };

export interface ZoneCoverage {
  /** `stub`: no zone data (AllChannelWarehouses); `f17`: shipping zones (ShippingZoneCoverage). */
  readonly source: 'stub' | 'f17';
  /**
   * `null`: there is no zone data, every channel warehouse counts. An empty `zoneIds`: no zone
   * covers the destination, nothing can be shipped there.
   */
  zonesCovering(channelId: string, destination: AvailabilityDestination): Promise<ZoneMatch | null>;
}

/** Without zone data every channel warehouse counts for every destination (engine tests). */
export class AllChannelWarehouses implements ZoneCoverage {
  readonly source = 'stub' as const;
  zonesCovering(): Promise<ZoneMatch | null> {
    return Promise.resolve(null);
  }
}

/** F11 `bundle_component`: the required components of a bundle variant, with their quantities. */
export interface BundleComponents {
  /** Only variants that have components appear in the map (optional components are left out). */
  components(
    variantIds: readonly string[],
  ): Promise<Map<string, { variantId: string; quantity: number }[]>>;
  /** The bundles that use any of these variants as a component: they are recomputed with them. */
  containing(variantIds: readonly string[]): Promise<string[]>;
}

export class NoBundles implements BundleComponents {
  containing(): Promise<string[]> {
    return Promise.resolve([]);
  }
  components(): Promise<Map<string, { variantId: string; quantity: number }[]>> {
    return Promise.resolve(new Map<string, { variantId: string; quantity: number }[]>());
  }
}

/**
 * What reservations (F10.6), allocations (F10.7) and preorders (F10.8) hold against availability.
 * The default reads `stock_reservation` and `stock_allocation` (`DbStockCommitments`);
 * `NoCommitments` holds nothing (tests of the engine alone).
 */
export interface StockCommitments {
  /** Σ `quantity_backordered` of the allocations and active reservations of each stock row. */
  backordered(stockIds: readonly string[]): Promise<Map<string, number>>;
  /** Preorder units sold: allocations plus active reservations, in the channel and in all channels. */
  preorderUsed(
    variantIds: readonly string[],
    channelId: string,
    excludeCheckoutId?: string,
  ): Promise<Map<string, { channel: number; global: number }>>;
  /** Units of the stock rows reserved by one checkout (they do not count against it, BR-F10-25). */
  ownReservations(checkoutId: string, stockIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Units of expired reservations the sweeper has not deleted yet, per row: availability ignores
   * them at once although `quantity_reserved` still counts them (BR-F10-26).
   */
  expiredReservations(stockIds: readonly string[]): Promise<Map<string, number>>;
  /** The allocations and active reservations of one row, for the row drawer (§12.4). */
  rowSummary(stockId: string): Promise<{
    allocations: { count: number; quantity: number; quantity_backordered: number };
    reservations: { count: number; quantity: number };
  }>;
}

export class NoCommitments implements StockCommitments {
  backordered(): Promise<Map<string, number>> {
    return Promise.resolve(new Map<string, number>());
  }
  preorderUsed(): Promise<Map<string, { channel: number; global: number }>> {
    return Promise.resolve(new Map<string, { channel: number; global: number }>());
  }
  ownReservations(): Promise<Map<string, number>> {
    return Promise.resolve(new Map<string, number>());
  }
  expiredReservations(): Promise<Map<string, number>> {
    return Promise.resolve(new Map<string, number>());
  }
  rowSummary() {
    return Promise.resolve({
      allocations: { count: 0, quantity: 0, quantity_backordered: 0 },
      reservations: { count: 0, quantity: 0 },
    });
  }
}

// ---------------------------------------------------------------------------------------------
// External sync (F10.14): the F24 connections that push stock levels (§8.15).

export type SyncConnection = {
  id: string;
  active: boolean;
  settings: InventorySyncSettings;
};

export interface InventoryConnections {
  /** The connection with its `settings.inventory`, or null when it does not exist. */
  find(connectionId: string): Promise<SyncConnection | null>;
  /** Active connections that master the warehouse and block platform adjustments. */
  blockingAdjustments(warehouseId: string): Promise<string[]>;
}

const inventorySettingsOf = (settings: Record<string, unknown>): InventorySyncSettings => {
  const parsed = InventorySyncSettingsSchema.safeParse(settings['inventory'] ?? {});
  return parsed.success ? parsed.data : {};
};

/** Reads F24 `integration_connection.settings.inventory` (read-only, like F24 reads F05 channels). */
export class DbInventoryConnections implements InventoryConnections {
  async find(connectionId: string): Promise<SyncConnection | null> {
    const [row] = await db
      .select({
        id: schema.integrationConnection.id,
        status: schema.integrationConnection.status,
        settings: schema.integrationConnection.settings,
      })
      .from(schema.integrationConnection)
      .where(
        sql`${schema.integrationConnection.id} = ${connectionId} and ${schema.integrationConnection.deleted_at} is null`,
      )
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      active: row.status === 'active',
      settings: inventorySettingsOf(row.settings),
    };
  }

  async blockingAdjustments(warehouseId: string): Promise<string[]> {
    const rows = await db
      .select({
        id: schema.integrationConnection.id,
        settings: schema.integrationConnection.settings,
      })
      .from(schema.integrationConnection)
      .where(
        sql`${schema.integrationConnection.status} = 'active' and ${schema.integrationConnection.deleted_at} is null
          and ${schema.integrationConnection.settings} ? 'inventory'`,
      );
    const refs = new Set([warehouseId, encodePublicId('wh', warehouseId)]);
    return rows
      .filter((row) => {
        const settings = inventorySettingsOf(row.settings);
        return (
          settings.allow_platform_adjustments !== true &&
          (settings.mastered_warehouse_ids ?? []).some((id) => refs.has(id))
        );
      })
      .map((row) => row.id);
  }
}

// ---------------------------------------------------------------------------------------------
// Preorder conversion (F10.8): what §8.11 needs of the orders (F18).

export type PreorderOrder = {
  id: string;
  number: string | null;
  /** FIFO key: when the order was placed (created, for one not placed yet). */
  placedAt: Date;
  destination: AvailabilityDestination | undefined;
  pickupWarehouseId: string | undefined;
};

export interface PreorderOrders {
  facts(orderIds: readonly string[]): Promise<Map<string, PreorderOrder>>;
}

/** Reads F18 `sales_order` (read-only): placement time, shipping country and pickup warehouse. */
export class DbPreorderOrders implements PreorderOrders {
  async facts(orderIds: readonly string[]): Promise<Map<string, PreorderOrder>> {
    if (orderIds.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.salesOrder.id,
        number: schema.salesOrder.number,
        placed_at: schema.salesOrder.placed_at,
        created_at: schema.salesOrder.created_at,
        shipping_address: schema.salesOrder.shipping_address,
        pickup: schema.salesOrder.collection_point_warehouse_id,
      })
      .from(schema.salesOrder)
      .where(
        sql`${schema.salesOrder.id} in (${sql.join(
          orderIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    return new Map(
      rows.map((row) => {
        const address = row.shipping_address;
        const destination: AvailabilityDestination | undefined = address
          ? {
              country: address.country,
              ...(address.country_area ? { country_area: address.country_area } : {}),
              ...(address.postal_code ? { postal_code: address.postal_code } : {}),
              ...(address.city ? { city: address.city } : {}),
            }
          : undefined;
        return [
          row.id,
          {
            id: row.id,
            number: row.number,
            placedAt: row.placed_at ?? row.created_at,
            destination,
            pickupWarehouseId: row.pickup ?? undefined,
          },
        ];
      }),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Notify-me (F10.12): F19 sends the back-in-stock message and records the shopper's consent.

export type BackInStockMessage = {
  requestId: string;
  deliveryChannel: 'email' | 'sms' | 'push';
  customerId: string | null;
  email: string | null;
  phone: string | null;
  locale: string;
  /** The sales channel, a raw uuid. */
  channelId: string;
  /** The `product` and `variant` render objects. */
  data: Record<string, unknown>;
};

/** Why messages of a delivery channel do or do not go out. */
export type BackInStockDelivery = 'ready' | 'off' | 'superseded' | 'not_configured';

export type BackInStockOutcome =
  | { status: 'queued'; messageId: string }
  /** The notification is off or has no template or sender: the request stays pending. */
  | { status: 'not_configured' }
  /** The recipient can never be reached (invalid or suppressed address). */
  | { status: 'failed'; error: string }
  /** Try again in a later wave. */
  | { status: 'retry'; error: string };

export type BackInStockConsent = {
  customerId: string | null;
  deliveryChannel: 'email' | 'sms' | 'push';
  marketing: boolean;
  source: 'storefront' | 'admin';
  consentTextVersion: string | null;
  ip: string | null;
  userAgent: string | null;
};

export interface BackInStockSender {
  readonly configured: boolean;
  /** `channelId`: the sales channel whose settings apply; null for the store-wide ones. */
  delivery(
    deliveryChannel: 'email' | 'sms' | 'push',
    channelId: string | null,
  ): Promise<BackInStockDelivery>;
  send(
    environmentId: string,
    actor: { requestId: string; principal: { actor: { type: string; id: string | null } } },
    message: BackInStockMessage,
  ): Promise<BackInStockOutcome>;
  /** The F19 consent record for topic `back_in_stock` (and `marketing`), or null when none is kept. */
  recordConsent(
    environmentId: string,
    actor: { requestId: string; principal: { actor: { type: string; id: string | null } } },
    consent: BackInStockConsent,
  ): Promise<string | null>;
}

/** Without F19 wired in, requests are captured and stay pending (§8.14: the dashboard warns). */
export class NoBackInStockSender implements BackInStockSender {
  readonly configured = false;
  delivery(): Promise<BackInStockDelivery> {
    return Promise.resolve('not_configured');
  }
  send(): Promise<BackInStockOutcome> {
    return Promise.resolve({ status: 'not_configured' });
  }
  recordConsent(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

/** F09 delivery URLs of public images; the module binds `asset.preview_urls`. */
export interface ProductImages {
  /** By asset uuid; images without a public rendition are left out. */
  urls(assetIds: readonly string[], preset: string): Promise<Map<string, string>>;
}

export class NoProductImages implements ProductImages {
  urls(): Promise<Map<string, string>> {
    return Promise.resolve(new Map<string, string>());
  }
}

export type InventoryDependencies = {
  audit: AuditWriter;
  references: InventoryReferences;
  zones: ZoneCoverage;
  bundles: BundleComponents;
  commitments: StockCommitments;
  connections: InventoryConnections;
  orders: PreorderOrders;
  backInStock: BackInStockSender;
  images: ProductImages;
};

export type InventoryModuleOptions = Partial<InventoryDependencies> & {
  /** The Redis connection of the scheduled jobs; without it the recompute queue is not drained. */
  jobsConnection?: Redis;
};

export function resolveInventoryDependencies(
  options: InventoryModuleOptions = {},
): InventoryDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbInventoryReferences(),
    // F17 zones decide the fulfillable warehouses (wired with F10.13 in place of the stub).
    zones: options.zones ?? new ShippingZoneCoverage(),
    bundles: options.bundles ?? new NoBundles(),
    commitments: options.commitments ?? new DbStockCommitments(),
    connections: options.connections ?? new DbInventoryConnections(),
    orders: options.orders ?? new DbPreorderOrders(),
    backInStock: options.backInStock ?? new NoBackInStockSender(),
    images: options.images ?? new NoProductImages(),
  };
}
