import {
  ApiError,
  encodePublicId,
  type AvailabilityDestination,
  type ExplainAvailability,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import {
  INF,
  availableOf,
  backorderHeadroomOf,
  backorderLimitOf,
  bundleComputed,
  finite,
  sellableOfRow,
  stockState,
  thresholdOf,
  type ChannelRules,
  type Computed,
  type DisplayMode,
  type RowFacts,
} from './availability-rules.js';
import type { BundleComponents, StockCommitments, ZoneCoverage } from './ports.js';

// F10 §8.2 fulfillable warehouses and §8.3 availability: loads what the rules need and applies
// them. `compute` answers for a batch of variants in one channel; every answer carries the trace
// `explain` renders (`inventory.explain_availability`), so the two cannot disagree.

export type Purpose = { kind: 'ship' } | { kind: 'pickup'; warehouseId: string };

export type AvailabilityParams = {
  channelId: string;
  destination?: AvailabilityDestination | undefined;
  purpose?: Purpose | undefined;
  forStaff?: boolean | undefined;
  /** The checkout whose own reservations do not count against it (BR-F10-25). */
  excludeCheckoutId?: string | undefined;
};

type ChannelWarehouse = {
  id: string;
  name: string;
  sort: number;
  isActive: boolean;
  isPrivate: boolean;
  isShippingEnabled: boolean;
  clickAndCollect: 'disabled' | 'local_stock' | 'all_warehouses';
};

export type Exclusion =
  'inactive' | 'shipping_disabled' | 'zone_not_covering' | 'not_pickup_warehouse';

type ChannelFacts = {
  rules: ChannelRules;
  scope: 'channel' | 'channel_and_destination';
  displayMode: DisplayMode;
  defaultCountry: string | null;
  warehouses: ChannelWarehouse[];
};

type VariantFacts = {
  id: string;
  sku: string | null;
  trackInventory: boolean;
  isPreorder: boolean;
  preorderEndAt: Date | null;
  preorderGlobalThreshold: number | null;
  maxQuantityPerOrder: number | null;
  typeKind: string;
  isShippingRequired: boolean;
  preorderChannelThreshold: number | null;
};

type StockFact = RowFacts & { stockId: string; warehouseId: string };

export type RowDetail = {
  stockId: string;
  warehouseId: string;
  onHand: number;
  allocated: number;
  reserved: number;
  available: number;
  safetyStock: number;
  sellable: number;
  backorderLimit: number;
  backordered: number;
  headroom: number;
  lowStockThreshold: number | null;
};

export type VariantResult = {
  variantId: string;
  sku: string | null;
  kind: 'stock' | 'not_tracked' | 'preorder' | 'bundle';
  computed: Computed;
  clickAndCollect: number;
  maxQuantityPerOrder: number | null;
  threshold: { value: number; source: 'channel_default' | 'row_overrides' } | null;
  preorder: {
    channelUsed: number;
    globalUsed: number;
    channelThreshold: number | null;
    globalThreshold: number | null;
    room: number;
    endsAt: Date | null;
  } | null;
  rows: RowDetail[];
  components: {
    variantId: string;
    quantity: number;
    units: number | null;
    result: VariantResult;
  }[];
  steps: { code: string; detail: Record<string, unknown> }[];
};

export type Fulfillable = {
  /** Every channel warehouse, with the reason it is left out (null: it counts), in channel order. */
  warehouses: (ChannelWarehouse & { excluded: Exclusion | null })[];
  /** The warehouses that count, in priority order. */
  usable: ChannelWarehouse[];
  zones: { source: 'stub' | 'f17'; applied: boolean; zoneIds: string[] };
  scope: 'channel' | 'channel_and_destination';
  purpose: 'ship' | 'pickup';
};

export type EngineContext = { channel: ChannelFacts; fulfillable: Fulfillable };

const MAX_DEPTH = 3;

export type AvailabilityEngine = ReturnType<typeof availabilityEngine>;

export function availabilityEngine(deps: {
  zones: ZoneCoverage;
  bundles: BundleComponents;
  commitments: StockCommitments;
}) {
  async function loadChannel(channelId: string): Promise<ChannelFacts> {
    const [row] = await db
      .select({
        settings: schema.channelInventorySettings,
        default_country: schema.channel.default_country,
      })
      .from(schema.channel)
      .leftJoin(
        schema.channelInventorySettings,
        sql`${schema.channelInventorySettings.channel_id} = ${schema.channel.id}`,
      )
      .where(sql`${schema.channel.id} = ${channelId}`)
      .limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'channel_id' });
    // A channel without a settings row (created before F10.2) behaves with the column defaults.
    const settings = row.settings ?? {
      backorder_policy: 'disallow' as const,
      backorder_limit_default: null,
      low_stock_threshold_default: 5,
      availability_scope: 'channel_and_destination' as const,
      stock_display_mode: 'in_out_only' as const,
    };
    const found = await db.execute<{
      id: string;
      name: string;
      sort: number;
      is_active: boolean;
      is_private: boolean;
      is_shipping_enabled: boolean;
      click_and_collect_option: ChannelWarehouse['clickAndCollect'];
    }>(sql`select w.id, w.name, cw.sort, w.is_active, w.is_private, w.is_shipping_enabled, w.click_and_collect_option
      from channel_warehouse cw join warehouse w on w.id = cw.warehouse_id and w.deleted_at is null
      where cw.channel_id = ${channelId} order by cw.sort`);
    return {
      rules: {
        backorderPolicy: settings.backorder_policy,
        backorderLimitDefault: settings.backorder_limit_default,
        lowStockThresholdDefault: settings.low_stock_threshold_default,
      },
      scope: settings.availability_scope,
      displayMode: settings.stock_display_mode,
      defaultCountry: row.default_country,
      warehouses: found.rows.map((warehouse) => ({
        id: warehouse.id,
        name: warehouse.name,
        sort: warehouse.sort,
        isActive: warehouse.is_active,
        isPrivate: warehouse.is_private,
        isShippingEnabled: warehouse.is_shipping_enabled,
        clickAndCollect: warehouse.click_and_collect_option,
      })),
    };
  }

  /** §8.2 `fulfillable_warehouses(channel, destination, purpose)`. */
  async function fulfillable(
    channelId: string,
    channel: ChannelFacts,
    destination: AvailabilityDestination | undefined,
    purpose: Purpose,
  ): Promise<Fulfillable> {
    const base: Fulfillable['warehouses'] = channel.warehouses.map((warehouse) => ({
      ...warehouse,
      excluded: warehouse.isActive ? null : 'inactive',
    }));
    const zones = { source: deps.zones.source, applied: false, zoneIds: [] as string[] };
    if (purpose.kind === 'ship') {
      for (const warehouse of base) {
        if (warehouse.excluded === null && !warehouse.isShippingEnabled) {
          warehouse.excluded = 'shipping_disabled';
        }
      }
      if (destination && channel.scope === 'channel_and_destination') {
        const match = await deps.zones.zonesCovering(channelId, destination);
        if (match) {
          zones.applied = true;
          zones.zoneIds = match.zoneIds;
          for (const warehouse of base) {
            if (warehouse.excluded === null && !match.warehouseIds.has(warehouse.id)) {
              warehouse.excluded = 'zone_not_covering';
            }
          }
        }
      }
      return {
        warehouses: base,
        usable: base.filter((warehouse) => warehouse.excluded === null),
        zones,
        scope: channel.scope,
        purpose: 'ship',
      };
    }
    const pickup = base.find((warehouse) => warehouse.id === purpose.warehouseId);
    if (!pickup || pickup.excluded !== null || pickup.clickAndCollect === 'disabled') {
      throw new ApiError({
        code: 'INVALID',
        field: 'pickup_warehouse_id',
        details: { reason: 'not_a_pickup_warehouse' },
      });
    }
    if (pickup.clickAndCollect === 'local_stock') {
      for (const warehouse of base) {
        if (warehouse.id !== pickup.id && warehouse.excluded === null) {
          warehouse.excluded = 'not_pickup_warehouse';
        }
      }
    }
    const usable = [pickup, ...base.filter((w) => w.excluded === null && w.id !== pickup.id)];
    return { warehouses: base, usable, zones, scope: channel.scope, purpose: 'pickup' };
  }

  async function loadVariants(
    ids: readonly string[],
    channelId: string,
  ): Promise<Map<string, VariantFacts>> {
    if (ids.length === 0) return new Map();
    const found = await db.execute<{
      id: string;
      sku: string | null;
      track_inventory: boolean;
      is_preorder: boolean;
      preorder_end_at: Date | string | null;
      preorder_global_threshold: number | null;
      max_quantity_per_order: number | null;
      kind: string;
      is_shipping_required: boolean;
      preorder_quantity_threshold: number | null;
    }>(sql`select v.id, v.sku::text as sku, v.track_inventory, v.is_preorder, v.preorder_end_at,
        v.preorder_global_threshold, v.max_quantity_per_order, pt.kind, pt.is_shipping_required,
        l.preorder_quantity_threshold
      from product_variant v
      join product p on p.id = v.product_id
      join product_type pt on pt.id = p.product_type_id
      left join variant_channel_listing l on l.variant_id = v.id and l.channel_id = ${channelId}
      where v.deleted_at is null and v.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
    return new Map(
      found.rows.map((row) => [
        row.id,
        {
          id: row.id,
          sku: row.sku,
          trackInventory: row.track_inventory,
          isPreorder: row.is_preorder,
          preorderEndAt: row.preorder_end_at === null ? null : new Date(row.preorder_end_at),
          preorderGlobalThreshold: row.preorder_global_threshold,
          maxQuantityPerOrder: row.max_quantity_per_order,
          typeKind: row.kind,
          isShippingRequired: row.is_shipping_required,
          preorderChannelThreshold: row.preorder_quantity_threshold,
        },
      ]),
    );
  }

  async function loadStock(
    ids: readonly string[],
    warehouseIds: readonly string[],
  ): Promise<Map<string, StockFact[]>> {
    const out = new Map<string, StockFact[]>();
    if (ids.length === 0 || warehouseIds.length === 0) return out;
    const found = await db.execute<{
      id: string;
      variant_id: string;
      warehouse_id: string;
      quantity_on_hand: number;
      quantity_allocated: number;
      quantity_reserved: number;
      safety_stock: number;
      low_stock_threshold: number | null;
      allow_backorder: boolean | null;
      backorder_limit: number | null;
    }>(sql`select id, variant_id, warehouse_id, quantity_on_hand, quantity_allocated, quantity_reserved,
        safety_stock, low_stock_threshold, allow_backorder, backorder_limit
      from stock where variant_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and warehouse_id in (${sql.join(
        warehouseIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
    for (const row of found.rows) {
      const list = out.get(row.variant_id) ?? [];
      list.push({
        stockId: row.id,
        warehouseId: row.warehouse_id,
        onHand: row.quantity_on_hand,
        allocated: row.quantity_allocated,
        reserved: row.quantity_reserved,
        safetyStock: row.safety_stock,
        lowStockThreshold: row.low_stock_threshold,
        allowBackorder: row.allow_backorder,
        backorderLimit: row.backorder_limit,
      });
      out.set(row.variant_id, list);
    }
    return out;
  }

  /** Answers for `variantIds` (uuids) in one channel. Missing or deleted variants are absent. */
  async function compute(
    variantIds: readonly string[],
    params: AvailabilityParams,
    preloaded?: { channel: ChannelFacts; fulfillable: Fulfillable },
  ): Promise<{ results: Map<string, VariantResult>; context: EngineContext }> {
    const channel = preloaded?.channel ?? (await loadChannel(params.channelId));
    const purpose = params.purpose ?? { kind: 'ship' as const };
    const place =
      preloaded?.fulfillable ??
      (await fulfillable(params.channelId, channel, params.destination, purpose));
    const forStaff = params.forStaff ?? false;

    // The requested variants and, up to MAX_DEPTH levels, the components of the bundles among them.
    const facts = new Map<string, VariantFacts>();
    const componentsOf = new Map<string, { variantId: string; quantity: number }[]>();
    let frontier = [...new Set(variantIds)];
    for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
      const loaded = await loadVariants(frontier, params.channelId);
      const bundles = [...loaded.values()].filter((facts2) => facts2.typeKind === 'bundle');
      const found = await deps.bundles.components(bundles.map((bundle) => bundle.id));
      for (const [id, variant] of loaded) facts.set(id, variant);
      const next = new Set<string>();
      for (const [id, parts] of found) {
        if (parts.length === 0) continue;
        componentsOf.set(id, parts);
        for (const part of parts) if (!facts.has(part.variantId)) next.add(part.variantId);
      }
      frontier = [...next];
    }

    const everyWarehouse = channel.warehouses.map((warehouse) => warehouse.id);
    const stock = await loadStock([...facts.keys()], everyWarehouse);
    const stockIds = [...stock.values()].flatMap((rows) => rows.map((row) => row.stockId));
    const backordered = await deps.commitments.backordered(stockIds);
    const own = params.excludeCheckoutId
      ? await deps.commitments.ownReservations(params.excludeCheckoutId, stockIds)
      : new Map<string, number>();
    const expired = await deps.commitments.expiredReservations(stockIds);
    const preorderIds = [...facts.values()]
      .filter((variant) => variant.isPreorder)
      .map((v) => v.id);
    const used = await deps.commitments.preorderUsed(
      preorderIds,
      params.channelId,
      params.excludeCheckoutId,
    );

    const now = new Date();
    const memo = new Map<string, VariantResult>();
    const usableIds = new Set(place.usable.map((warehouse) => warehouse.id));
    const order = new Map(place.usable.map((warehouse, index) => [warehouse.id, index]));

    function tracked(
      variant: VariantFacts,
      hasRows: boolean,
    ): { tracked: boolean; reason: string } {
      if (!variant.trackInventory) return { tracked: false, reason: 'track_inventory_off' };
      const kind = variant.typeKind;
      const unstocked =
        kind === 'service' ||
        ((kind === 'digital' || kind === 'gift_card') && !variant.isShippingRequired);
      // BR-F10-19: such variants are untracked unless they were given stock rows on purpose.
      if (unstocked && !hasRows) return { tracked: false, reason: 'product_type_not_stocked' };
      return { tracked: true, reason: 'tracked' };
    }

    function collectOf(rows: RowDetail[]): number {
      const pickups = place.warehouses.filter(
        (warehouse) =>
          warehouse.isActive && warehouse.clickAndCollect !== 'disabled' && !warehouse.isPrivate,
      );
      if (pickups.length === 0) return 0;
      const sellable = new Map(rows.map((row) => [row.warehouseId, row.sellable]));
      if (pickups.some((warehouse) => warehouse.clickAndCollect === 'all_warehouses')) {
        return rows
          .filter((row) => channel.warehouses.some((w) => w.id === row.warehouseId && w.isActive))
          .reduce((sum, row) => sum + row.sellable, 0);
      }
      return Math.max(0, ...pickups.map((warehouse) => sellable.get(warehouse.id) ?? 0));
    }

    function one(id: string, depth: number): VariantResult | undefined {
      const cached = memo.get(id);
      if (cached) return cached;
      const variant = facts.get(id);
      if (!variant) return undefined;
      const base = {
        variantId: id,
        sku: variant.sku,
        maxQuantityPerOrder: variant.maxQuantityPerOrder,
      };
      const steps: VariantResult['steps'] = [];
      const parts = componentsOf.get(id);
      let result: VariantResult;

      if (variant.typeKind === 'bundle' && parts && depth < MAX_DEPTH) {
        const components = parts.flatMap((part) => {
          const inner = one(part.variantId, depth + 1);
          return inner ? [{ part, inner }] : [];
        });
        const computed = bundleComputed(
          components.map(({ part, inner }) => ({
            quantity: part.quantity,
            computed: inner.computed,
          })),
          channel.rules.lowStockThresholdDefault,
        );
        steps.push({ code: 'bundle', detail: { components: components.length } });
        steps.push({ code: 'state', detail: { state: computed.state } });
        result = {
          ...base,
          kind: 'bundle',
          computed,
          clickAndCollect: components.length
            ? Math.min(
                ...components.map(({ part, inner }) =>
                  Math.floor(inner.clickAndCollect / part.quantity),
                ),
              )
            : 0,
          threshold: null,
          preorder: null,
          rows: [],
          components: components.map(({ part, inner }) => ({
            variantId: part.variantId,
            quantity: part.quantity,
            units:
              inner.computed.maxPurchasable === INF
                ? null
                : Math.floor(inner.computed.maxPurchasable / part.quantity),
            result: inner,
          })),
          steps,
        };
        memo.set(id, result);
        return result;
      }

      const allRows = stock.get(id) ?? [];
      const rowsOf = (list: StockFact[]): RowDetail[] =>
        list.map((row) => {
          const backorderedHere = backordered.get(row.stockId) ?? 0;
          const ownHere = own.get(row.stockId) ?? 0;
          // BR-F10-25/26: own active and anyone's expired reservations do not count.
          const freed = ownHere + (expired.get(row.stockId) ?? 0);
          const adjusted = { ...row, reserved: Math.max(0, row.reserved - freed) };
          return {
            stockId: row.stockId,
            warehouseId: row.warehouseId,
            onHand: row.onHand,
            allocated: row.allocated,
            reserved: row.reserved,
            available: availableOf(adjusted),
            safetyStock: row.safetyStock,
            sellable: sellableOfRow(adjusted, forStaff),
            backorderLimit: backorderLimitOf(row, channel.rules),
            backordered: backorderedHere,
            headroom: backorderHeadroomOf(row, channel.rules, backorderedHere),
            lowStockThreshold: row.lowStockThreshold,
          };
        });
      const detail = rowsOf(allRows);
      const track = tracked(variant, allRows.length > 0);
      steps.push({ code: 'tracking', detail: { tracked: track.tracked, reason: track.reason } });

      if (!track.tracked) {
        result = {
          ...base,
          kind: 'not_tracked',
          computed: {
            state: 'not_tracked',
            quantity: null,
            backorder: 0,
            isAvailable: true,
            maxPurchasable: INF,
          },
          clickAndCollect: 0,
          threshold: null,
          preorder: null,
          rows: detail,
          components: [],
          steps,
        };
      } else if (
        variant.isPreorder &&
        (variant.preorderEndAt === null || variant.preorderEndAt > now)
      ) {
        const counted = used.get(id) ?? { channel: 0, global: 0 };
        const channelRoom =
          variant.preorderChannelThreshold === null
            ? INF
            : variant.preorderChannelThreshold - counted.channel;
        const globalRoom =
          variant.preorderGlobalThreshold === null
            ? INF
            : variant.preorderGlobalThreshold - counted.global;
        const room = Math.max(0, Math.min(channelRoom, globalRoom));
        steps.push({
          code: 'preorder',
          detail: {
            room: finite(room),
            channel_used: counted.channel,
            global_used: counted.global,
          },
        });
        result = {
          ...base,
          kind: 'preorder',
          computed: {
            state: room > 0 ? 'preorder' : 'out_of_stock',
            quantity: finite(room),
            backorder: 0,
            isAvailable: room > 0,
            maxPurchasable: room,
          },
          clickAndCollect: 0,
          threshold: null,
          preorder: {
            channelUsed: counted.channel,
            globalUsed: counted.global,
            channelThreshold: variant.preorderChannelThreshold,
            globalThreshold: variant.preorderGlobalThreshold,
            room,
            endsAt: variant.preorderEndAt,
          },
          rows: detail,
          components: [],
          steps,
        };
      } else {
        const counting = detail
          .filter((row) => usableIds.has(row.warehouseId))
          .sort((a, b) => (order.get(a.warehouseId) ?? 0) - (order.get(b.warehouseId) ?? 0));
        const countingFacts = allRows.filter((row) => usableIds.has(row.warehouseId));
        const sell = counting.reduce((sum, row) => sum + row.sellable, 0);
        const headroom = counting.reduce((sum, row) => sum + row.headroom, 0);
        const threshold = thresholdOf(countingFacts, channel.rules);
        const state = stockState(sell, headroom, threshold.value);
        steps.push({
          code: 'warehouses',
          detail: { considered: place.usable.length, rows: counting.length },
        });
        steps.push({ code: 'sellable', detail: { sellable: sell } });
        steps.push({ code: 'backorder_headroom', detail: { headroom: finite(headroom) } });
        steps.push({ code: 'threshold', detail: { ...threshold } });
        steps.push({ code: 'state', detail: { state } });
        result = {
          ...base,
          kind: 'stock',
          computed: {
            state,
            quantity: sell,
            backorder: headroom,
            isAvailable: sell + headroom > 0,
            maxPurchasable: sell + headroom,
          },
          clickAndCollect: collectOf(detail),
          threshold,
          preorder: null,
          rows: detail,
          components: [],
          steps,
        };
      }
      memo.set(id, result);
      return result;
    }

    const results = new Map<string, VariantResult>();
    for (const id of new Set(variantIds)) {
      const value = one(id, 0);
      if (value) results.set(id, value);
    }
    return { results, context: { channel, fulfillable: place } };
  }

  async function context(params: AvailabilityParams): Promise<EngineContext> {
    const channel = await loadChannel(params.channelId);
    const fulfillablePlace = await fulfillable(
      params.channelId,
      channel,
      params.destination,
      params.purpose ?? { kind: 'ship' },
    );
    return { channel, fulfillable: fulfillablePlace };
  }

  return { compute, context, loadChannel };
}

// ---------------------------------------------------------------------------------------------
// Presentation

export function presentAvailability(result: VariantResult, channelId: string) {
  const { computed } = result;
  return {
    variant_id: encodePublicId('var', result.variantId),
    channel_id: encodePublicId('chn', channelId),
    state: computed.state,
    quantity: computed.quantity,
    backorder_quantity: finite(computed.backorder),
    is_available: computed.isAvailable,
    max_purchasable: finite(computed.maxPurchasable),
    click_and_collect_quantity: result.clickAndCollect,
  };
}

export function presentExplain(
  result: VariantResult,
  channelId: string,
  place: Fulfillable,
): ExplainAvailability {
  const rowsByWarehouse = new Map(result.rows.map((row) => [row.warehouseId, row]));
  return {
    variant_id: encodePublicId('var', result.variantId),
    channel_id: encodePublicId('chn', channelId),
    kind: result.kind,
    scope: place.scope,
    purpose: place.purpose,
    zones: {
      source: place.zones.source,
      applied: place.zones.applied,
      zone_ids: place.zones.zoneIds,
    },
    warehouses: place.warehouses.map((warehouse) => {
      const row = rowsByWarehouse.get(warehouse.id);
      return {
        warehouse_id: encodePublicId('wh', warehouse.id),
        name: warehouse.name,
        sort: warehouse.sort,
        considered: warehouse.excluded === null,
        excluded_reason: warehouse.excluded,
        is_private: warehouse.isPrivate,
        stock: row
          ? {
              stock_id: encodePublicId('stk', row.stockId),
              quantity_on_hand: row.onHand,
              quantity_allocated: row.allocated,
              quantity_reserved: row.reserved,
              quantity_available: row.available,
              safety_stock: row.safetyStock,
              sellable: row.sellable,
              backorder_limit: finite(row.backorderLimit),
              quantity_backordered: row.backordered,
              backorder_headroom: finite(row.headroom),
              low_stock_threshold: row.lowStockThreshold,
            }
          : null,
      };
    }),
    threshold: result.threshold,
    preorder: result.preorder
      ? {
          channel_used: result.preorder.channelUsed,
          global_used: result.preorder.globalUsed,
          channel_threshold: result.preorder.channelThreshold,
          global_threshold: result.preorder.globalThreshold,
          room: finite(result.preorder.room),
          ends_at: result.preorder.endsAt ? result.preorder.endsAt.toISOString() : null,
        }
      : null,
    components: result.components.map((component) => ({
      variant_id: encodePublicId('var', component.variantId),
      quantity: component.quantity,
      units: component.units,
      explain: presentExplain(component.result, channelId, place),
    })),
    steps: result.steps,
    result: presentAvailability(result, channelId),
  };
}
