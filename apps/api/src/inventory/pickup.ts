import type { AvailabilityDestination } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import {
  addDays,
  estimateTransferArrival,
  isHoliday,
  localClock,
  minutesOf,
  weekdayOf,
  zonedInstant,
  type Holiday,
  type WarehouseCalendar,
} from '../shipping/calendar.js';
import { holidayOf, warehouseCalendars } from '../warehouses/calendar.js';
import { INF } from './availability-rules.js';
import { availabilityEngine, type EngineContext, type VariantResult } from './availability.js';
import type { InventoryDependencies } from './ports.js';

// F10 §8.20 click & collect points for a checkout, §9.9 `inventory.fulfillable_warehouses` and the
// resolver of the Storefront operation `variant.availability_by_store` (§9.10), slice F10.13.
// Functions take uuids and run in the caller's scope; F15 and F17 call them in-process.

export type DemandLine = { variantId: string; quantity: number };
export type Near = { latitude: number; longitude: number };

type Interval = { open: string; close: string };
export type OpeningHours = {
  regular?: Record<string, Interval[]>;
  exceptions?: { date: string; intervals: Interval[]; note?: string }[];
  note?: string;
};

/** A click & collect warehouse with what a shopper may see of it (never a private one, BR-F10-02). */
export type PickupWarehouse = {
  id: string;
  name: string;
  slug: string;
  address: Record<string, unknown>;
  latitude: number | null;
  longitude: number | null;
  openingHours: OpeningHours;
  pickupInstructions: string | null;
  timezone: string;
  pickupReadyMinutes: number;
  option: 'local_stock' | 'all_warehouses';
  sort: number;
  holidays: Holiday[];
};

export type PickupPoint = {
  warehouse: PickupWarehouse;
  isAvailable: boolean;
  /** When the order can be collected; null when the point cannot serve the demand. */
  readyAt: Date | null;
  /** `local`: from the point's own stock; `transfer`: other warehouses send the goods first. */
  readiness: 'local' | 'transfer' | null;
  distanceKm: number | null;
};

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/**
 * The first moment at or after `instant` the warehouse is open (§8.20 "aligned to opening_hours"):
 * an exception for the date wins, a holiday closes the day, else the regular hours of the weekday.
 * Without any published hours ("by appointment") the instant is returned unchanged.
 */
export function alignToOpeningHours(
  instant: Date,
  hours: OpeningHours,
  holidays: readonly Holiday[],
  timezone: string,
): Date {
  const regular = hours.regular ?? {};
  const exceptions = new Map(
    (hours.exceptions ?? []).map((entry) => [entry.date, entry.intervals]),
  );
  const published =
    Object.values(regular).some((list) => list.length > 0) ||
    [...exceptions.values()].some((list) => list.length > 0);
  if (!published) return instant;
  const clock = localClock(instant, timezone);
  for (let day = 0; day <= 370; day += 1) {
    const date = addDays(clock.date, day);
    const intervals =
      exceptions.get(date) ??
      (isHoliday(date, holidays) ? [] : (regular[DAY_KEYS[weekdayOf(date) - 1] ?? 'mon'] ?? []));
    const sorted = [...intervals].sort((a, b) => minutesOf(a.open) - minutesOf(b.open));
    for (const interval of sorted) {
      const open = minutesOf(interval.open);
      const close = minutesOf(interval.close);
      if (day === 0) {
        if (clock.minutes >= close) continue;
        if (clock.minutes >= open) return instant;
      }
      return zonedInstant(date, open, timezone);
    }
  }
  return instant;
}

/** Great-circle distance in km (haversine), rounded to 10 m. */
export function distanceKm(a: Near, b: Near): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
  return Math.round(km * 100) / 100;
}

/**
 * Units of a variant the warehouses accepted by `at` can sell: untracked and preorder variants
 * are not limited (§8.20), a bundle is limited by its scarcest component.
 */
export function unitsAt(result: VariantResult, at: (warehouseId: string) => boolean): number {
  switch (result.kind) {
    case 'not_tracked':
    case 'preorder':
      return INF;
    case 'bundle': {
      let units = INF;
      for (const component of result.components) {
        const inner = unitsAt(component.result, at);
        if (inner !== INF) units = Math.min(units, Math.floor(inner / component.quantity));
      }
      return units;
    }
    case 'stock':
      return result.rows
        .filter((row) => at(row.warehouseId))
        .reduce((sum, row) => sum + Math.max(0, row.sellable), 0);
  }
}

/** The stock-kind variants behind a result with the units each must supply (bundles expanded). */
function leafNeeds(result: VariantResult, quantity: number): [VariantResult, number][] {
  if (result.kind === 'stock') return [[result, quantity]];
  if (result.kind === 'bundle') {
    return result.components.flatMap((component) =>
      leafNeeds(component.result, quantity * component.quantity),
    );
  }
  return [];
}

export function demandOf(lines: readonly DemandLine[]): Map<string, number> {
  const demand = new Map<string, number>();
  for (const line of lines) {
    demand.set(line.variantId, (demand.get(line.variantId) ?? 0) + line.quantity);
  }
  return demand;
}

type PickupRow = {
  id: string;
  name: string;
  slug: string;
  address: Record<string, unknown>;
  latitude: string | null;
  longitude: string | null;
  opening_hours: OpeningHours | null;
  pickup_instructions: string | null;
  opening_hours_note: string | null;
  timezone: string;
  pickup_ready_minutes: number | null;
  click_and_collect_option: 'local_stock' | 'all_warehouses';
  sort: number;
  holidays: Record<string, unknown>[] | null;
};

/** The active, public click & collect warehouses of a channel in channel order, translated to `locale`. */
export async function loadPickupWarehouses(
  channelId: string,
  locale?: string | null,
): Promise<PickupWarehouse[]> {
  const found = await db.execute<PickupRow>(sql`
    select w.id, coalesce(t.name, w.name) as name, w.slug, w.address,
      w.latitude::text as latitude, w.longitude::text as longitude, w.opening_hours,
      coalesce(t.pickup_instructions, w.pickup_instructions) as pickup_instructions,
      t.opening_hours_note, w.timezone, w.pickup_ready_minutes, w.click_and_collect_option,
      cw.sort, w.holidays
    from channel_warehouse cw
    join warehouse w on w.id = cw.warehouse_id
    left join warehouse_translation t
      on t.warehouse_id = w.id and t.locale = ${locale ?? null} and t.status = 'published'
    where cw.channel_id = ${channelId} and w.deleted_at is null and w.is_active
      and not w.is_private and w.click_and_collect_option <> 'disabled'
    order by cw.sort`);
  return found.rows.map((row) => {
    const hours: OpeningHours = { ...(row.opening_hours ?? {}) };
    if (row.opening_hours_note !== null) hours.note = row.opening_hours_note;
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      address: row.address,
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      openingHours: hours,
      pickupInstructions: row.pickup_instructions,
      timezone: row.timezone,
      pickupReadyMinutes: row.pickup_ready_minutes ?? 0,
      option: row.click_and_collect_option,
      sort: row.sort,
      holidays: (row.holidays ?? []).map(holidayOf),
    };
  });
}

export type PickupQuery = {
  channelId: string;
  lines: readonly DemandLine[];
  /** The checkout whose own reservations do not count against it (BR-F10-25). */
  checkoutId?: string | undefined;
  near?: Near | undefined;
  locale?: string | null | undefined;
  now?: Date | undefined;
};

export function pickupService(
  deps: Pick<InventoryDependencies, 'zones' | 'bundles' | 'commitments'>,
) {
  const engine = availabilityEngine(deps);

  /** Ready after the preparation time, at the next opening (`local_stock`, own stock). */
  const localReady = (point: PickupWarehouse, now: Date) =>
    alignToOpeningHours(
      new Date(now.getTime() + point.pickupReadyMinutes * 60_000),
      point.openingHours,
      point.holidays,
      point.timezone,
    );

  /**
   * §8.20 `all_warehouses` when the point lacks stock: the other channel warehouses (channel order)
   * that send what is missing; the slowest transfer decides (`F17.estimate_transfer_arrival`).
   */
  function transferReady(
    point: PickupWarehouse,
    needs: readonly [VariantResult, number][],
    order: readonly string[],
    calendars: ReadonlyMap<string, WarehouseCalendar>,
    now: Date,
  ): Date | null {
    const sources = new Set<string>();
    for (const [result, units] of needs) {
      let missing = units - unitsAt(result, (id) => id === point.id);
      if (missing <= 0) continue;
      const sellable = new Map(result.rows.map((row) => [row.warehouseId, row.sellable]));
      for (const id of order) {
        if (missing <= 0) break;
        if (id === point.id) continue;
        const here = Math.max(0, sellable.get(id) ?? 0);
        if (here <= 0) continue;
        sources.add(id);
        missing -= here;
      }
    }
    if (sources.size === 0) return null;
    const target = calendars.get(point.id) ?? null;
    let arrival: string | null = null;
    for (const id of sources) {
      const calendar = calendars.get(id);
      if (!calendar) continue;
      const date = estimateTransferArrival(calendar, target, now).arrival_date;
      if (arrival === null || date > arrival) arrival = date;
    }
    if (arrival === null) return null;
    const delivered = zonedInstant(arrival, 0, point.timezone);
    const start = delivered > now ? delivered : now;
    return alignToOpeningHours(
      new Date(start.getTime() + point.pickupReadyMinutes * 60_000),
      point.openingHours,
      point.holidays,
      point.timezone,
    );
  }

  function evaluate(
    point: PickupWarehouse,
    demand: ReadonlyMap<string, number>,
    results: ReadonlyMap<string, VariantResult>,
    order: readonly string[],
    calendars: ReadonlyMap<string, WarehouseCalendar>,
    now: Date,
  ): Pick<PickupPoint, 'isAvailable' | 'readyAt' | 'readiness'> {
    const unavailable = { isAvailable: false, readyAt: null, readiness: null };
    let local = true;
    let reachable = true;
    const needs: [VariantResult, number][] = [];
    for (const [variantId, quantity] of demand) {
      const result = results.get(variantId);
      if (!result) return unavailable;
      if (unitsAt(result, (id) => id === point.id) < quantity) local = false;
      const max = result.computed.maxPurchasable;
      if (max !== INF && max < quantity) reachable = false;
      needs.push(...leafNeeds(result, quantity));
    }
    if (point.option === 'local_stock' || local) {
      if (!local) return unavailable;
      return { isAvailable: true, readyAt: localReady(point, now), readiness: 'local' };
    }
    if (!reachable) return unavailable;
    return {
      isAvailable: true,
      readyAt: transferReady(point, needs, order, calendars, now),
      readiness: 'transfer',
    };
  }

  const activeOrder = (context: EngineContext) =>
    context.channel.warehouses.filter((warehouse) => warehouse.isActive).map((w) => w.id);

  /** §8.20 `pickup_points(checkout)`. */
  async function pickupPoints(query: PickupQuery): Promise<PickupPoint[]> {
    const points = await loadPickupWarehouses(query.channelId, query.locale);
    if (points.length === 0) return [];
    const now = query.now ?? new Date();
    const demand = demandOf(query.lines);
    let results = new Map<string, VariantResult>();
    let order: string[] = [];
    if (demand.size > 0) {
      // Every `all_warehouses` point sees the same warehouses (pickup purpose, §8.2), and the rows
      // of every channel warehouse come with any computation, so one call serves all points.
      const anchor = points.find((point) => point.option === 'all_warehouses') ?? points[0];
      const computed = await engine.compute([...demand.keys()], {
        channelId: query.channelId,
        purpose: { kind: 'pickup', warehouseId: (anchor as PickupWarehouse).id },
        excludeCheckoutId: query.checkoutId,
      });
      results = computed.results;
      order = activeOrder(computed.context);
    }
    const calendars = await warehouseCalendars([...order, ...points.map((point) => point.id)]);
    const out = points.map((point): PickupPoint => {
      const verdict = evaluate(point, demand, results, order, calendars, now);
      return {
        warehouse: point,
        ...verdict,
        distanceKm:
          query.near && point.latitude !== null && point.longitude !== null
            ? distanceKm(query.near, { latitude: point.latitude, longitude: point.longitude })
            : null,
      };
    });
    return out.sort(
      (a, b) =>
        Number(b.isAvailable) - Number(a.isAvailable) ||
        (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
        a.warehouse.sort - b.warehouse.sort,
    );
  }

  /**
   * §9.9 `inventory.fulfillable_warehouses(channel, destination, lines)`: the warehouses that may
   * ship to the destination (§8.2, channel order) and whether each holds every line on its own.
   * `needsStock` is false when no line is tracked (untracked, preorder): no warehouse is needed.
   */
  async function fulfillableWarehouses(query: {
    channelId: string;
    destination?: AvailabilityDestination | undefined;
    lines: readonly DemandLine[];
    checkoutId?: string | undefined;
  }): Promise<{
    warehouses: { warehouseId: string; canFulfillAll: boolean; missing: string[] }[];
    needsStock: boolean;
  }> {
    const demand = demandOf(query.lines);
    const params = {
      channelId: query.channelId,
      destination: query.destination,
      purpose: { kind: 'ship' as const },
      excludeCheckoutId: query.checkoutId,
    };
    if (demand.size === 0) {
      const context = await engine.context(params);
      return {
        warehouses: context.fulfillable.usable.map((warehouse) => ({
          warehouseId: warehouse.id,
          canFulfillAll: true,
          missing: [],
        })),
        needsStock: false,
      };
    }
    const { results, context } = await engine.compute([...demand.keys()], params);
    const needsStock = [...demand.keys()].some((variantId) => {
      const result = results.get(variantId);
      return result !== undefined && unitsAt(result, () => true) !== INF;
    });
    return {
      warehouses: context.fulfillable.usable.map((warehouse) => {
        const missing = [...demand].flatMap(([variantId, quantity]) => {
          const result = results.get(variantId);
          return result && unitsAt(result, (id) => id === warehouse.id) >= quantity
            ? []
            : [variantId];
        });
        return { warehouseId: warehouse.id, canFulfillAll: missing.length === 0, missing };
      }),
      needsStock,
    };
  }

  /**
   * §9.10 `variant.availability_by_store`: per variant and click & collect warehouse what a shopper
   * may see. A `local_stock` point shows its own stock, an `all_warehouses` point the channel's.
   */
  async function availabilityByStore(query: {
    channelId: string;
    variantIds: readonly string[];
    near?: Near | undefined;
    country?: string | undefined;
    radiusKm: number;
    locale?: string | null | undefined;
    now?: Date | undefined;
  }) {
    const now = query.now ?? new Date();
    let points = await loadPickupWarehouses(query.channelId, query.locale);
    if (query.country !== undefined) {
      points = points.filter((point) => {
        const country = point.address['country'];
        return typeof country === 'string' && country.toUpperCase() === query.country;
      });
    }
    const located = points
      .map((point) => ({
        point,
        distance:
          query.near && point.latitude !== null && point.longitude !== null
            ? distanceKm(query.near, { latitude: point.latitude, longitude: point.longitude })
            : null,
      }))
      .filter((entry) => entry.distance === null || entry.distance <= query.radiusKm)
      .sort(
        (a, b) =>
          (a.distance ?? Infinity) - (b.distance ?? Infinity) || a.point.sort - b.point.sort,
      );
    const ids = [...new Set(query.variantIds)];
    const perPoint = new Map<string, { results: Map<string, VariantResult>; ctx: EngineContext }>();
    let shared: { results: Map<string, VariantResult>; ctx: EngineContext } | undefined;
    for (const { point } of located) {
      if (point.option === 'all_warehouses' && shared) {
        perPoint.set(point.id, shared);
        continue;
      }
      const computed = await engine.compute(ids, {
        channelId: query.channelId,
        purpose: { kind: 'pickup', warehouseId: point.id },
      });
      const entry = { results: computed.results, ctx: computed.context };
      if (point.option === 'all_warehouses') shared = entry;
      perPoint.set(point.id, entry);
    }
    const anyContext = [...perPoint.values()][0]?.ctx;
    const order = anyContext ? activeOrder(anyContext) : [];
    const calendars = await warehouseCalendars([...order, ...located.map((e) => e.point.id)]);
    return {
      displayMode: anyContext?.channel.displayMode ?? null,
      items: ids.map((variantId) => ({
        variantId,
        stores: located.flatMap(({ point, distance }) => {
          const entry = perPoint.get(point.id);
          const result = entry?.results.get(variantId);
          if (!entry || !result) return [];
          const verdict = evaluate(
            point,
            new Map([[variantId, 1]]),
            entry.results,
            order,
            calendars,
            now,
          );
          return [
            {
              point,
              distanceKm: distance,
              result,
              displayMode: entry.ctx.channel.displayMode,
              readyInMinutes:
                verdict.readyAt === null
                  ? null
                  : Math.max(0, Math.ceil((verdict.readyAt.getTime() - now.getTime()) / 60_000)),
            },
          ];
        }),
      })),
    };
  }

  return { pickupPoints, fulfillableWarehouses, availabilityByStore };
}

export type PickupService = ReturnType<typeof pickupService>;
