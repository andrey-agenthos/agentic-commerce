import {
  decodePublicId,
  encodePublicId,
  shippingError,
  type ExternalShippingMethod,
  type DeliveryOption,
  type DeliverySnapshot,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { presentPickupWarehouse } from '../inventory/pickup.handlers.js';
import { notFound, type EventContext } from '../attributes/support.js';
import {
  estimateDelivery,
  slowest,
  type DeliveryEstimate,
  type WarehouseCalendar,
} from './calendar.js';
import { channelCountryCodes, zonesForMethods } from './coverage.js';
import {
  buildProfile,
  computePrice,
  eligibility,
  packFor,
  unitsOf,
  type Destination,
  type MethodCfg,
  type Profile,
  type ProfileItem,
  type Reason,
} from './engine.js';
import type { LiveRate } from './carriers/rates.js';
import { idList, loadMethodConfigs, shmId, type MethodRow } from './method-data.js';
import { formatDecimal, ONE, roundCurrency } from './money.js';
import { convertAmount } from './carriers/rates.js';
import { createHash } from 'node:crypto';
import { pack, volumeOf, type Sides } from './packing.js';
import { loadPackages } from './packages/package-data.js';
import type { PickupPointRequirement, ShippingDependencies } from './ports.js';

// F17 §8.4 `list_delivery_options`, §9.10 `quote`, `validate_selection`, `snapshot` and §8.12
// `free_shipping_progress` (slice F17.3), with the §8.9 estimates of F17.4. Functions take raw
// uuids and run in the caller's scope; F15 checkout and F18 orders call them in-process, the
// Admin operations `delivery.*` and the Storefront `shipping.*` operations wrap them.

export type DeliveryLine = { variantId: string; quantity: number };

/** §8.4 input. `subtotal` is after discounts, 4-decimal units in the channel's price basis. */
export type DeliveryContext = {
  channelId: string;
  currency: string;
  decimals: number;
  destination: Destination | null;
  lines: readonly DeliveryLine[];
  subtotal: bigint;
  checkoutId?: string | undefined;
  locale?: string | null | undefined;
  now: Date;
  /** The Storefront estimator leaves click & collect points to the checkout. */
  collectionPoints?: boolean;
  /** Who asks (carrier health events of live rates); a system actor when absent. */
  eventContext?: EventContext | undefined;
  /** §8.4 C/D: app methods and the filter webhook (the Storefront estimator leaves them out). */
  appMethods?: boolean;
  /** `checkout` (default) asks `checkout.filter_shipping_methods`, the others `order.filter_shipping_methods`. */
  purpose?: 'checkout' | 'draft_order' | 'order_edit';
};

/** §5.5.1 `external_app.cache_ttl_seconds` default: the fallback cache of an app's last answer. */
const APP_CACHE_TTL_SECONDS = 300;
const APP_CACHE_LIMIT = 5000;
const appCaches = new WeakMap<
  ShippingDependencies,
  Map<string, { methods: ExternalShippingMethod[]; expiresAt: number }>
>();

/** `app:<app public id>:<method id>` → its parts. */
export function parseAppOptionId(id: string): { appId: string; methodId: string } | null {
  const match = /^app:([^:]+):(.+)$/.exec(id);
  return match ? { appId: match[1] as string, methodId: match[2] as string } : null;
}

type AccountRow = schema.CarrierAccountRow;

const SYSTEM_CONTEXT: EventContext = {
  requestId: 'delivery-options',
  principal: { actor: { type: 'system', id: null } },
};

/** The carrier accounts of methods (raw uuid → row). */
export async function loadAccounts(rows: readonly MethodRow[]): Promise<Map<string, AccountRow>> {
  const ids = [
    ...new Set(rows.flatMap((row) => (row.carrier_account_id ? [row.carrier_account_id] : []))),
  ];
  if (ids.length === 0) return new Map();
  const found = await db
    .select()
    .from(schema.carrierAccount)
    .where(sql`${schema.carrierAccount.id} in (${idList(ids)})`);
  return new Map(found.map((row) => [row.id, row]));
}

/** §8.5 with §8.8 for one method: the price, its estimate, and the live rate when one was used. */
export type MethodPrice =
  | {
      ok: true;
      amount: bigint;
      amount_before_free: bigint;
      free_applied: boolean;
      estimated: boolean;
      estimate: DeliveryEstimate | null;
      rate: LiveRate | null;
    }
  | { ok: false; reason: Reason };

export type DeliveryExplanation = {
  method_id: string | null;
  code: Reason['code'] | 'NO_ZONE';
  details: Record<string, unknown> | null;
};

export type FreeShippingProgress = {
  threshold: { amount: string; currency: string };
  remaining: { amount: string; currency: string };
  method_id: string;
  method_name: string;
  is_qualified: boolean;
  basis: 'subtotal_after_discounts';
};

export type DeliveryOptions = {
  requires_shipping: boolean;
  needs_address: boolean;
  currency: string;
  options: DeliveryOption[];
  explanations: DeliveryExplanation[];
  free_shipping: FreeShippingProgress | null;
};

const TYPE_RANK: Record<DeliveryOption['type'], number> = {
  shipping: 0,
  local_delivery: 1,
  pickup_point: 2,
  external: 3,
  collection_point: 4,
};

/** Method → option type (§8.4 B). */
function optionType(row: MethodRow): DeliveryOption['type'] {
  if (row.fulfillment_type === 'pickup_point') return 'pickup_point';
  if (row.fulfillment_type === 'local_delivery') return 'local_delivery';
  return 'shipping';
}

/** The `DeliveryEstimate` as the contract shows it (public warehouse id). */
export function presentEstimate(estimate: DeliveryEstimate | null) {
  return estimate === null
    ? null
    : { ...estimate, source_warehouse_id: encodePublicId('wh', estimate.source_warehouse_id) };
}

export function deliveryOptionsService(deps: ShippingDependencies) {
  /** §8.3 shipment profile of the cart lines (only lines that require shipping). */
  async function profileOf(ctx: DeliveryContext): Promise<{
    profile: Profile;
    shippable: DeliveryLine[];
  }> {
    const variants = await deps.catalog.variants([
      ...new Set(ctx.lines.map((line) => line.variantId)),
    ]);
    const items: ProfileItem[] = [];
    const shippable: DeliveryLine[] = [];
    for (const [index, line] of ctx.lines.entries()) {
      const variant = variants.get(line.variantId);
      if (!variant) throw notFound(`lines[${String(index)}].variant_id`);
      if (!variant.requires_shipping) continue;
      shippable.push(line);
      items.push({
        product_id: variant.product_id,
        variant_id: variant.variant_id,
        quantity: line.quantity,
        weight: variant.weight,
        dims: variant.dims,
      });
    }
    return { profile: buildProfile(items, ctx.subtotal, await loadPackages()), shippable };
  }

  /** The methods of the zones covering the destination, with configs and translated names. */
  async function methodsFor(channelId: string, destination: Destination, locale?: string | null) {
    const zones = await zonesForMethods(channelId, destination);
    if (zones.length === 0) return { zones, methods: [] };
    const rows = await db
      .select()
      .from(schema.shippingMethod)
      .where(
        sql`${schema.shippingMethod.shipping_zone_id} in (${idList(zones.map((zone) => zone.id))})`,
      )
      .orderBy(schema.shippingMethod.sort, schema.shippingMethod.name);
    const configs = new Map(
      (await loadMethodConfigs(rows, channelId)).map((config) => [config.id, config]),
    );
    const accounts = await loadAccounts(rows);
    const names = new Map<string, { name: string | null; description: unknown }>();
    if (locale && rows.length > 0) {
      const translated = await db.execute<{
        shipping_method_id: string;
        name: string | null;
        description: unknown;
      }>(sql`select shipping_method_id, name, description from shipping_method_translation
        where shipping_method_id in (${idList(rows.map((row) => row.id))})
          and locale = ${locale} and status = 'published'`);
      for (const row of translated.rows) names.set(row.shipping_method_id, row);
    }
    return {
      zones,
      methods: rows.flatMap((row) => {
        const cfg = configs.get(row.id);
        if (!cfg) return [];
        const tr = names.get(row.id);
        return [
          {
            row,
            cfg,
            account:
              row.carrier_account_id === null
                ? null
                : (accounts.get(row.carrier_account_id) ?? null),
            name: tr?.name ?? row.name,
            description: (tr?.description ?? row.description ?? null) as Record<
              string,
              unknown
            > | null,
          },
        ];
      }),
    };
  }

  /** BR-F17-32 source: the first warehouse holding every line, else the slowest of the split. */
  async function sourceOf(
    ctx: DeliveryContext,
    shippable: readonly DeliveryLine[],
  ): Promise<{ calendars: WarehouseCalendar[]; canShip: boolean }> {
    const found = await deps.inventory.fulfillableWarehouses({
      channelId: ctx.channelId,
      destination: ctx.destination
        ? {
            country: ctx.destination.country,
            ...(ctx.destination.country_area ? { country_area: ctx.destination.country_area } : {}),
            ...(ctx.destination.postal_code ? { postal_code: ctx.destination.postal_code } : {}),
          }
        : undefined,
      lines: shippable,
      checkoutId: ctx.checkoutId,
    });
    const whole = found.warehouses.find((warehouse) => warehouse.canFulfillAll);
    const holding = found.warehouses.filter((warehouse) =>
      shippable.some((line) => !warehouse.missing.includes(line.variantId)),
    );
    const ids = whole
      ? [whole.warehouseId]
      : holding.length > 0
        ? holding.map((warehouse) => warehouse.warehouseId)
        : found.warehouses.slice(0, 1).map((warehouse) => warehouse.warehouseId);
    const calendars = await deps.inventory.calendars(ids);
    return {
      calendars: ids.flatMap((id) => {
        const calendar = calendars.get(id);
        return calendar ? [calendar] : [];
      }),
      canShip: !found.needsStock || found.warehouses.length > 0,
    };
  }

  /**
   * §8.9 for a method; `carrierTransit` (the live quote's transit days) replaces the method's when
   * `use_carrier_estimate` is on (F17.8).
   */
  function estimateFor(
    row: MethodRow,
    sources: readonly WarehouseCalendar[],
    now: Date,
    carrierTransit?: { min: number | null; max: number | null } | null,
  ) {
    const carrier =
      row.use_carrier_estimate && carrierTransit && carrierTransit.min !== null
        ? carrierTransit
        : null;
    const timing = {
      processingDaysOverride: row.processing_days_override,
      cutoffOverride: row.cutoff_time_override,
      transitDaysMin: carrier ? carrier.min : row.transit_days_min,
      transitDaysMax: carrier ? carrier.max : row.transit_days_max,
      deliveryWeekdays: row.delivery_weekdays.map(Number),
    };
    let result: DeliveryEstimate | null = null;
    for (const source of sources) {
      const estimate = estimateDelivery(timing, source, now);
      if (estimate === null) return null;
      result = result === null ? estimate : slowest(result, estimate);
    }
    return result;
  }

  async function list(ctx: DeliveryContext): Promise<DeliveryOptions> {
    const money = (units: bigint) => ({
      amount: formatDecimal(units, ctx.decimals),
      currency: ctx.currency,
    });
    const { profile, shippable } = await profileOf(ctx);
    const out: DeliveryOptions = {
      requires_shipping: profile.requires_shipping,
      needs_address: false,
      currency: ctx.currency,
      options: [],
      explanations: [],
      free_shipping: null,
    };
    if (!profile.requires_shipping) return out;

    // A. Collection points (BR-F17-30): price 0, restricted to the channel's countries.
    if (ctx.collectionPoints !== false) {
      const countries = await channelCountryCodes(ctx.channelId);
      const points = await deps.inventory.pickupPoints({
        channelId: ctx.channelId,
        lines: shippable,
        checkoutId: ctx.checkoutId,
        locale: ctx.locale,
        now: ctx.now,
      });
      for (const point of points) {
        const country = point.warehouse.address['country'];
        if (countries.size > 0 && !(typeof country === 'string' && countries.has(country))) {
          continue;
        }
        out.options.push({
          ...blankOption(),
          id: encodePublicId('wh', point.warehouse.id),
          type: 'collection_point',
          name: point.warehouse.name,
          price: money(0n),
          is_available: point.isAvailable,
          unavailable_reason: point.isAvailable ? null : 'NOT_IN_STOCK_AT_POINT',
          warehouse: presentPickupWarehouse(point.warehouse),
          ready_at: point.readyAt?.toISOString() ?? null,
        });
      }
    }

    if (ctx.destination === null) {
      out.needs_address = true;
      out.free_shipping = await freeShippingProgress(ctx, { profile, shippable });
      return out;
    }

    // B. Zone methods.
    const { zones, methods } = await methodsFor(ctx.channelId, ctx.destination, ctx.locale);
    if (zones.length === 0)
      out.explanations.push({ method_id: null, code: 'NO_ZONE', details: null });
    const appsOn = ctx.appMethods !== false;
    let source = methods.length > 0 || appsOn ? await sourceOf(ctx, shippable) : undefined;
    /** Apps with `external_app` methods in the matched zones: offered when one of them is eligible. */
    const gates = new Map<string, { eligible: boolean; ttl: number }>();
    // Sequential: live rates share the request's transaction (one query at a time).
    for (const method of methods) {
      const option = await evaluate(ctx, method, profile, source);
      if (!option.is_available && option.unavailable_reason !== null) {
        out.explanations.push({
          method_id: option.id,
          code: option.unavailable_reason as Reason['code'],
          details: option.metadata['reason_details'] as Record<string, unknown> | null,
        });
      }
      if (method.row.rate_type === 'external_app') {
        const appId = method.row.external_app_id;
        if (appId === null) continue;
        const ttl = method.row.rate_config['cache_ttl_seconds'];
        const gate = gates.get(appId) ?? {
          eligible: false,
          ttl: typeof ttl === 'number' ? ttl : APP_CACHE_TTL_SECONDS,
        };
        gate.eligible ||= option.is_available;
        gates.set(appId, gate);
        continue; // the app's own methods stand in for it (§8.4 C)
      }
      out.options.push(option);
    }

    if (appsOn) {
      source ??= await sourceOf(ctx, shippable);
      const payload = appPayload(ctx, profile, zones);
      out.options.push(...(await appOptions(ctx, payload, gates, source)));
      await filterOptions(ctx, payload, out);
    }

    // E. Order: available first; type, price, method sort, name; collection points last.
    const sortOf = new Map(methods.map((method) => [shmId(method.row.id), method.row.sort]));
    const priceOf = (option: DeliveryOption) =>
      option.price === null ? Number.POSITIVE_INFINITY : Number(option.price.amount);
    out.options.sort(
      (a, b) =>
        Number(b.is_available) - Number(a.is_available) ||
        TYPE_RANK[a.type] - TYPE_RANK[b.type] ||
        priceOf(a) - priceOf(b) ||
        (sortOf.get(a.id) ?? 0) - (sortOf.get(b.id) ?? 0) ||
        a.name.localeCompare(b.name),
    );
    out.free_shipping = await freeShippingProgress(ctx, { profile, shippable, methods, source });
    return out;
  }

  /** §9.9 the checkout part of the app payloads (public ids, grams, mm, channel amounts). */
  function appPayload(
    ctx: DeliveryContext,
    profile: Profile,
    zones: readonly { id: string; name: string }[],
  ): Record<string, unknown> {
    const grams = (units: bigint) => Number(units) / Number(ONE);
    return {
      checkout: {
        id: ctx.checkoutId ? encodePublicId('chk', ctx.checkoutId) : null,
        channel: encodePublicId('chn', ctx.channelId),
        currency: ctx.currency,
        destination: ctx.destination,
        lines: profile.items.map((item) => ({
          variant_id: encodePublicId('var', item.variant_id),
          quantity: item.quantity,
          weight_g: grams(item.weight),
          dims: item.dims ? item.dims.map(grams) : null,
        })),
        subtotal: formatDecimal(roundCurrency(ctx.subtotal, ctx.decimals), ctx.decimals),
        total_weight_g: grams(profile.actual_weight),
      },
      zones: zones.map((zone) => ({ id: encodePublicId('shz', zone.id), name: zone.name })),
      purpose: ctx.purpose ?? 'checkout',
    };
  }

  /**
   * §8.4 C, BR-F17-26: every subscribed app's methods as `external` options, validated (channel
   * currency, amount, tax class); an app that fails answers its last response for the same
   * checkout within the TTL (fail-open), else nothing.
   */
  async function appOptions(
    ctx: DeliveryContext,
    payload: Record<string, unknown>,
    gates: ReadonlyMap<string, { eligible: boolean; ttl: number }>,
    source: Source,
  ): Promise<DeliveryOption[]> {
    const answers = await deps.appMethods.listMethods(payload);
    if (answers.length === 0) return [];
    let cache = appCaches.get(deps);
    if (!cache) {
      cache = new Map();
      appCaches.set(deps, cache);
    }
    const checkoutKey =
      ctx.checkoutId ?? createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const now = deps.now().getTime();
    const out: DeliveryOption[] = [];
    for (const answer of answers) {
      if (answer.appId === null) continue;
      const gate = gates.get(answer.appId);
      if (gate && !gate.eligible) continue;
      const ttl = gate?.ttl ?? APP_CACHE_TTL_SECONDS;
      const key = `${answer.appId}|${ctx.channelId}|${checkoutKey}`;
      let entries: ExternalShippingMethod[] | null = null;
      if (answer.ok) {
        entries = answer.value;
        if (ttl > 0) {
          if (cache.size >= APP_CACHE_LIMIT) cache.clear();
          cache.set(key, { methods: entries, expiresAt: now + ttl * 1000 });
        }
      } else {
        const hit = cache.get(key);
        if (hit && hit.expiresAt > now) entries = hit.methods;
      }
      if (!entries) continue;
      const seen = new Set<string>();
      for (const entry of entries) {
        const option = await appOption(ctx, answer.appId, entry, source);
        if (!option || seen.has(option.id)) continue;
        seen.add(option.id);
        out.push(option);
      }
    }
    return out;
  }

  /** One app method as an option, or null when BR-F17-26 drops it (E12: another currency). */
  async function appOption(
    ctx: DeliveryContext,
    appId: string,
    entry: ExternalShippingMethod,
    source: Source,
  ): Promise<DeliveryOption | null> {
    if (entry.currency.toUpperCase() !== ctx.currency) return null;
    if (!/^\d+(\.\d+)?$/.test(entry.amount)) return null;
    let taxClass: string | null = null;
    if (entry.tax_class_id) {
      const id = decodePublicId('txc', entry.tax_class_id);
      if (id === undefined || !(await deps.catalog.taxClassExists(id))) return null;
      taxClass = entry.tax_class_id;
    }
    const amount = roundCurrency(convertAmount(ONE, entry.amount), ctx.decimals);
    const min = entry.min_delivery_days ?? null;
    let estimate: DeliveryEstimate | null = null;
    if (min !== null) {
      for (const calendar of source?.calendars ?? []) {
        const next = estimateDelivery(
          {
            processingDaysOverride: null,
            cutoffOverride: null,
            transitDaysMin: min,
            transitDaysMax: Math.max(entry.max_delivery_days ?? min, min),
            deliveryWeekdays: [1, 2, 3, 4, 5],
          },
          calendar,
          ctx.now,
        );
        if (next) estimate = estimate === null ? next : slowest(estimate, next);
      }
    }
    return {
      ...blankOption(),
      id: `app:${encodePublicId('app', appId)}:${entry.id}`,
      type: 'external',
      name: entry.name,
      price: { amount: formatDecimal(amount, ctx.decimals), currency: ctx.currency },
      tax_class_id: taxClass,
      requires_pickup_point: entry.requires_pickup_point ?? false,
      estimate: presentEstimate(estimate),
      metadata: {
        ...(entry.metadata ?? {}),
        ...(entry.description ? { description: entry.description } : {}),
      },
    };
  }

  /**
   * §8.4 D, BR-F17-27: the filter webhook may only remove options; a failing app filters nothing
   * (fail-open; the extension framework logs the call).
   */
  async function filterOptions(
    ctx: DeliveryContext,
    payload: Record<string, unknown>,
    out: DeliveryOptions,
  ): Promise<void> {
    const offered = out.options.filter((option) => option.is_available);
    if (offered.length === 0) return;
    const purpose = (ctx.purpose ?? 'checkout') === 'checkout' ? 'checkout' : 'order';
    const answers = await deps.appMethods.filterMethods(purpose, {
      [purpose]: payload['checkout'],
      options: offered.map((option) => ({
        id: option.id,
        type: option.type,
        name: option.name,
        price: option.price,
      })),
    });
    for (const answer of answers) {
      if (!answer.ok) continue;
      for (const excluded of answer.value.excluded) {
        const option = out.options.find(
          (candidate) => candidate.id === excluded.id && candidate.is_available,
        );
        if (!option) continue;
        const details = {
          reason: excluded.reason ?? null,
          app_id: answer.appId === null ? null : encodePublicId('app', answer.appId),
        };
        option.is_available = false;
        option.unavailable_reason = 'FILTERED_BY_APP';
        option.metadata = { ...option.metadata, reason_details: details };
        out.explanations.push({ method_id: option.id, code: 'FILTERED_BY_APP', details });
      }
    }
  }

  type Method = Awaited<ReturnType<typeof methodsFor>>['methods'][number];
  type Source = Awaited<ReturnType<typeof sourceOf>> | undefined;

  /**
   * §8.5 (with the live rate of §8.8 for `carrier_calculated`, check 10) and §8.9 for a method that
   * passed eligibility. A failed live rate falls back per `on_failure` (BR-F17-24).
   */
  async function priceMethod(
    ctx: DeliveryContext,
    method: { row: MethodRow; cfg: MethodCfg; account: AccountRow | null },
    destination: Destination,
    profile: Profile,
    source: Source,
  ): Promise<MethodPrice> {
    const { row, cfg, account } = method;
    const calendars = source?.calendars ?? [];
    let rate: LiveRate | null = null;
    let failure: string | null = null;
    if (row.rate_type === 'carrier_calculated') {
      if (account === null) {
        failure = 'no_account';
      } else {
        const origin =
          account.sender_address_source === 'custom'
            ? account.custom_sender_address
            : (calendars[0]?.address ?? null);
        const shipBy = estimateFor({ ...row, transit_days_min: 0 }, calendars, ctx.now);
        const live = await deps.rates.quote({
          account,
          method: cfg,
          serviceCode: row.carrier_service_code,
          profile,
          origin,
          destination,
          currency: ctx.currency,
          decimals: ctx.decimals,
          shipDate: shipBy?.ship_by_date ?? null,
          now: ctx.now,
          context: ctx.eventContext ?? SYSTEM_CONTEXT,
        });
        if (live.ok) rate = live.rate;
        else if (live.hide) {
          return {
            ok: false,
            reason: { code: 'CARRIER_UNAVAILABLE', details: { reason: live.reason } },
          };
        } else failure = live.reason;
      }
    }
    const estimate = estimateFor(
      row,
      calendars,
      ctx.now,
      rate ? { min: rate.transit_days_min, max: rate.transit_days_max } : null,
    );
    const priced = computePrice(cfg, destination, profile, ctx.decimals, rate?.amount ?? null);
    if (!priced.ok) {
      const fallback = cfg.listing?.fallback_price ?? null;
      if (priced.code === 'CARRIER_UNAVAILABLE' || fallback === null) {
        return {
          ok: false,
          reason: {
            code: priced.code,
            ...(failure !== null ? { details: { reason: failure } } : {}),
          },
        };
      }
      const amount = roundCurrency(fallback, ctx.decimals);
      return {
        ok: true,
        amount,
        amount_before_free: amount,
        free_applied: false,
        estimated: true,
        estimate,
        rate: null,
      };
    }
    return { ...priced, estimate, rate };
  }

  /** §8.4 B for one method: eligibility 1–10, price (§8.5, §8.8), estimate (§8.9). */
  async function evaluate(
    ctx: DeliveryContext,
    method: Method,
    profile: Profile,
    source: Source,
  ): Promise<DeliveryOption> {
    const { row, cfg } = method;
    const money = (units: bigint) => ({
      amount: formatDecimal(units, ctx.decimals),
      currency: ctx.currency,
    });
    const base: DeliveryOption = {
      ...blankOption(),
      id: shmId(row.id),
      type: optionType(row),
      name: method.name,
      description: method.description,
      tax_class_id: row.tax_class_id === null ? null : encodePublicId('txc', row.tax_class_id),
      carrier: method.account?.carrier ?? null,
      service_code: row.carrier_service_code,
      requires_pickup_point: row.fulfillment_type === 'pickup_point',
      pickup_point_provider: row.pickup_point_provider,
      pickup_point_types: row.pickup_point_types,
      requires_phone: row.requires_phone,
      allows_cash_on_delivery: row.allows_cash_on_delivery,
    };
    const refused = (reason: Reason): DeliveryOption => ({
      ...base,
      is_available: false,
      unavailable_reason: reason.code,
      metadata: { reason_details: reason.details ?? null },
    });
    if (!row.is_active) return refused({ code: 'METHOD_INACTIVE' });
    if (ctx.destination === null) return refused({ code: 'NOT_IN_CHANNEL' });
    const reason = eligibility(cfg, ctx.destination, profile);
    if (reason) return refused(reason);
    // 8: some warehouse of a covering zone can ship (untracked and preorder carts need none).
    if (source && !source.canShip) return refused({ code: 'NO_WAREHOUSE_CAN_SHIP' });
    if (row.rate_type === 'external_app') return base; // a gate for the app's methods (§8.4 C)
    const priced = await priceMethod(ctx, method, ctx.destination, profile, source);
    if (!priced.ok) return refused(priced.reason);
    return {
      ...base,
      price: money(priced.amount),
      original_price: priced.free_applied ? money(priced.amount_before_free) : null,
      is_free_by_threshold: priced.free_applied,
      is_estimated_price: priced.estimated,
      estimate: presentEstimate(priced.estimate),
      service_code: priced.rate?.service_code ?? row.carrier_service_code,
      quote_reference: priced.rate?.reference ?? null,
      quote_expires_at: priced.rate?.expires_at?.toISOString() ?? null,
    };
  }

  /**
   * §8.12: the nearest threshold among methods available for the destination (default: the
   * channel's default country) ignoring the order-value check (5): `free_above`, or the minimum
   * order value of a `free` method.
   */
  async function freeShippingProgress(
    ctx: DeliveryContext,
    known?: {
      profile: Profile;
      shippable: readonly DeliveryLine[];
      methods?: Method[];
      source?: Source;
    },
  ): Promise<FreeShippingProgress | null> {
    let destination = ctx.destination;
    if (destination === null) {
      const found = await db.execute<{ default_country: string | null }>(
        sql`select default_country from channel where id = ${ctx.channelId}`,
      );
      const country = found.rows[0]?.default_country?.trim();
      if (!country) return null;
      destination = { country };
    }
    const profile: Profile = known?.profile ?? {
      ...buildProfile([], ctx.subtotal),
      requires_shipping: true,
    };
    const methods =
      known?.methods && ctx.destination !== null
        ? known.methods
        : (await methodsFor(ctx.channelId, destination, ctx.locale)).methods;
    if (known?.source && !known.source.canShip) return null;
    const candidates: { method: Method; threshold: bigint; price: bigint }[] = [];
    for (const method of methods) {
      const { row, cfg } = method;
      const listing = cfg.listing;
      if (!row.is_active || !listing) continue;
      const relaxed: MethodCfg = {
        ...cfg,
        listing: { ...listing, min_order_value: null, max_order_value: null },
      };
      if (eligibility(relaxed, destination, profile)) continue;
      let threshold: bigint;
      if (listing.free_above !== null) threshold = listing.free_above;
      else if (row.rate_type === 'free') threshold = listing.min_order_value ?? 0n;
      else continue;
      const priced = computePrice(relaxed, destination, profile, ctx.decimals);
      candidates.push({
        method,
        threshold,
        price: priced.ok ? priced.amount_before_free : (listing.fallback_price ?? 0n),
      });
    }
    if (candidates.length === 0) return null;
    const pick = (pool: typeof candidates) =>
      [...pool].sort((a, b) =>
        a.threshold === b.threshold ? Number(a.price - b.price) : Number(a.threshold - b.threshold),
      )[0];
    const ahead = pick(candidates.filter((c) => c.threshold > ctx.subtotal));
    const qualified = pick(candidates.filter((c) => c.threshold <= ctx.subtotal));
    const best = ahead ?? qualified;
    if (!best) return null;
    const money = (units: bigint) => ({
      amount: formatDecimal(roundCurrency(units, ctx.decimals), ctx.decimals),
      currency: ctx.currency,
    });
    const remaining = best.threshold > ctx.subtotal ? best.threshold - ctx.subtotal : 0n;
    return {
      threshold: money(best.threshold),
      remaining: money(remaining),
      method_id: shmId(best.method.row.id),
      method_name: best.method.name,
      is_qualified: qualified !== undefined,
      basis: 'subtotal_after_discounts',
    };
  }

  /** §9.10 `quote`: the selected option now, or `OPTION_NO_LONGER_AVAILABLE`. */
  async function quote(optionId: string, ctx: DeliveryContext): Promise<DeliveryOption> {
    const listed = await list(ctx);
    const option = listed.options.find((candidate) => candidate.id === optionId);
    if (!option?.is_available) {
      throw shippingError('OPTION_NO_LONGER_AVAILABLE', 'option_id', {
        reason: option?.unavailable_reason ?? null,
      });
    }
    return option;
  }

  /**
   * §9.10 `validate_selection` (BR-F17-18, BR-F17-28) and `snapshot`. A pickup point is
   * `<provider>:<external id>`; the F17.9 directory checks it exists and fits.
   */
  async function validateSelection(
    selection: { optionId: string; pickupPointId?: string | undefined; phone?: string | undefined },
    ctx: DeliveryContext,
  ): Promise<{ option: DeliveryOption; snapshot: DeliverySnapshot }> {
    const option = await quote(selection.optionId, ctx);
    let pickupPoint: Record<string, unknown> | null = null;
    if (option.requires_pickup_point) {
      if (!selection.pickupPointId) throw shippingError('PICKUP_POINT_REQUIRED', 'pickup_point_id');
      const { profile } = await profileOf(ctx);
      const methodId = decodePublicId('shm', option.id);
      const rows =
        methodId === undefined
          ? []
          : await db
              .select()
              .from(schema.shippingMethod)
              .where(sql`${schema.shippingMethod.id} = ${methodId}`)
              .limit(1);
      const [cfg] = await loadMethodConfigs(rows, ctx.channelId);
      pickupPoint = await deps.pickupPoints.validate(selection.pickupPointId, {
        provider: option.pickup_point_provider,
        types: option.pickup_point_types,
        country: ctx.destination?.country ?? null,
        parcel: parcelOf(profile, cfg),
      });
    }
    if (option.requires_phone && !selection.phone?.trim()) {
      throw shippingError('PHONE_REQUIRED', 'phone');
    }
    return { option, snapshot: snapshot(option, pickupPoint) };
  }

  return {
    list,
    quote,
    validateSelection,
    freeShippingProgress,
    profileOf,
    sourceOf,
    estimateFor,
    priceMethod,
  };
}

/**
 * The packed parcel for the pickup point fit (BR-F17-28): the gross grams of the packing (§8.7)
 * for the method and the outer sides of its largest parcel in mm.
 */
function parcelOf(
  profile: Profile,
  method: MethodCfg | undefined,
): PickupPointRequirement['parcel'] {
  const units = 10_000n;
  const packing = method ? packFor(method, profile) : pack(unitsOf(profile), profile.packages);
  if (!packing.ok) return { weight_grams: Number(profile.actual_weight / units), dims_mm: null };
  let largest: Sides | null = null;
  let gross = 0n;
  for (const parcel of packing.parcels) {
    gross += parcel.gross_weight;
    if (parcel.outer && (!largest || volumeOf(parcel.outer) > volumeOf(largest))) {
      largest = parcel.outer;
    }
  }
  return {
    weight_grams: Number(gross / units),
    dims_mm: largest
      ? (largest.map((value) => Number(value / units)) as [number, number, number])
      : null,
  };
}

/** §9.10 `snapshot(option, pickup_point)`: what F15 stores on `checkout_delivery` (§5.16). */
export function snapshot(
  option: DeliveryOption,
  pickupPoint: Record<string, unknown> | null,
): DeliverySnapshot {
  const external =
    typeof pickupPoint?.['external_id'] === 'string' ? pickupPoint['external_id'] : null;
  return {
    delivery_type: option.type,
    option_id: option.id,
    shipping_method_id: option.id.startsWith('shm_') ? option.id : null,
    pickup_warehouse_id: option.type === 'collection_point' ? option.id : null,
    external_method_id: option.type === 'external' ? option.id : null,
    external_app_id:
      option.type === 'external' ? (parseAppOptionId(option.id)?.appId ?? null) : null,
    name: option.name,
    carrier: option.carrier,
    service_code: option.service_code,
    pickup_point_provider: pickupPoint ? option.pickup_point_provider : null,
    pickup_point_external_id: external,
    pickup_point_snapshot: pickupPoint,
    price_amount: option.price?.amount ?? '0',
    original_price_amount: option.original_price?.amount ?? null,
    currency: option.price?.currency ?? '',
    tax_class_id: option.tax_class_id,
    estimate: option.estimate,
    ready_at: option.ready_at,
    quote_reference: option.quote_reference,
    quote_expires_at: option.quote_expires_at,
  };
}

function blankOption(): DeliveryOption {
  return {
    id: '',
    type: 'shipping',
    name: '',
    description: null,
    price: null,
    original_price: null,
    is_free_by_threshold: false,
    is_estimated_price: false,
    tax_class_id: null,
    carrier: null,
    service_code: null,
    requires_pickup_point: false,
    pickup_point_provider: null,
    pickup_point_types: [],
    requires_phone: false,
    allows_cash_on_delivery: false,
    estimate: null,
    quote_reference: null,
    quote_expires_at: null,
    is_available: true,
    unavailable_reason: null,
    warehouse: null,
    ready_at: null,
    metadata: {},
  };
}
