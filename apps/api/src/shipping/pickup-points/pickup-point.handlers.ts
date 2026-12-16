import {
  carrierSearchPickupPoints,
  carrierSyncPickupPoints,
  CarrierPickupPointPageSchema,
  decodePublicId,
  encodePublicId,
  PICKUP_POINT_TYPES,
  shippingError,
  type carrierAccountSyncPickupPoints,
  type CarrierAdapterPickupPoint,
  type pickupPointSearch,
  type pickupPointsGet,
  type pickupPointsSearch,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../../attributes/support.js';
import type { OperationContext, OperationHandler } from '../../gateway/handlers.js';
import { carrierFailure } from '../carriers/carrier.handlers.js';
import type { ShippingDependencies } from '../ports.js';
import {
  adapterTypes,
  boundingBox,
  carriersOfProvider,
  findPoint,
  haversineKm,
  isOpenAt,
  parsePointId,
  pointValues,
  presentPoint,
  providerOfCarrier,
  upsertPoints,
} from './directory.js';

// F17 §9.7 `pickup_points.search` / `pickup_points.get`, the dashboard `pickup_point.search`
// (§12.9) and `carrier_account.sync_pickup_points` (§9.4, BR-F17-29) — slice F17.9.

type AccountRow = schema.CarrierAccountRow;
type SearchInput = z.output<(typeof pickupPointsSearch)['input']>;
type Center = { lat: number; lng: number };

/** Live search only refreshes an area whose cache is older than this (§8.13). */
const LIVE_SEARCH_STALE_MS = 24 * 60 * 60 * 1000;
/** A sync stops after this many pages per country (≈ 500 000 points at 1 000 a page). */
const MAX_SYNC_PAGES = 500;
const ADAPTER_SEARCH_LIMIT = 50;

export function pickupPointHandlers(deps: ShippingDependencies) {
  const runtime = deps.carriers;

  /** The carrier account that answers live searches for a provider (an active one that can). */
  async function liveAccount(
    provider: string,
    preferred: string | null,
  ): Promise<AccountRow | null> {
    const t = schema.carrierAccount;
    const carriers = carriersOfProvider(provider);
    const rows = await db
      .select()
      .from(t)
      .where(
        sql`${t.is_active} and (${t.capabilities}->>'pickup_points')::boolean
          and (${t.id} = ${preferred} or ${
            carriers.length > 0
              ? sql`${t.carrier} in (${sql.join(
                  carriers.map((carrier) => sql`${carrier}`),
                  sql`, `,
                )})`
              : sql`false`
          })`,
      )
      .orderBy(sql`${t.id} = ${preferred} desc`, t.created_at)
      .limit(1);
    return rows[0] ?? null;
  }

  async function liveSearch(
    account: AccountRow,
    provider: string,
    query: Record<string, unknown>,
    context: OperationContext,
  ): Promise<CarrierAdapterPickupPoint[]> {
    const result = await runtime.call(
      account,
      'search_pickup_points',
      account.app_id === null
        ? query
        : { ...query, carrier_account_id: encodePublicId('cra', account.id), mode: account.mode },
      context,
      { appPoint: carrierSearchPickupPoints },
    );
    if (!result.ok) return []; // fail-open: the cache answers alone
    const page = CarrierPickupPointPageSchema.safeParse(result.output);
    if (!page.success) return [];
    const environment = environmentOf(context);
    await upsertPoints(
      page.data.points.map((point) => pointValues(point, environment.id, provider, account.id)),
    );
    return page.data.points;
  }

  /** The method's provider, types and carrier account (`shipping_method_id`), or the input's. */
  async function scopeOf(input: SearchInput) {
    const requested = (input.types ?? '')
      .split(',')
      .map((type) => type.trim())
      .filter((type) => type !== '');
    for (const type of requested) {
      if (!(PICKUP_POINT_TYPES as readonly string[]).includes(type)) {
        throw invalid('types', 'unknown_type', { type });
      }
    }
    if (input.shipping_method_id !== undefined) {
      const id = decodePublicId('shm', input.shipping_method_id);
      if (id === undefined) throw notFound('shipping_method_id');
      const [method] = await db
        .select({
          provider: schema.shippingMethod.pickup_point_provider,
          types: schema.shippingMethod.pickup_point_types,
          account: schema.shippingMethod.carrier_account_id,
          fulfillment: schema.shippingMethod.fulfillment_type,
        })
        .from(schema.shippingMethod)
        .where(sql`${schema.shippingMethod.id} = ${id}`)
        .limit(1);
      if (!method) throw notFound('shipping_method_id');
      if (method.fulfillment !== 'pickup_point' || method.provider === null) {
        throw invalid('shipping_method_id', 'not_a_pickup_point_method');
      }
      const allowed = method.types;
      const types =
        allowed.length === 0
          ? requested
          : requested.length === 0
            ? [...allowed]
            : requested.filter((type) => allowed.includes(type));
      if (allowed.length > 0 && types.length === 0) return null;
      return { provider: method.provider, types, account: method.account };
    }
    if (input.provider === undefined) throw invalid('provider', 'required');
    return { provider: input.provider, types: requested, account: null };
  }

  /** §8.13 center: coordinates, else the centroid of the cached points of a postal code or city. */
  async function centroid(provider: string, input: SearchInput): Promise<Center | null> {
    if (input.country === undefined) return null;
    const t = schema.pickupPoint;
    const where =
      input.postal_code !== undefined
        ? sql`${t.postal_code} = ${input.postal_code.replace(/\s+/g, '').toUpperCase()}`
        : input.city !== undefined
          ? sql`lower(${t.city}) = lower(${input.city})`
          : null;
    if (where === null) return null;
    const [row] = await db
      .select({
        lat: sql<string | null>`avg(${t.latitude})`,
        lng: sql<string | null>`avg(${t.longitude})`,
      })
      .from(t)
      .where(
        sql`${t.provider} = ${provider} and ${t.status} = 'active' and ${t.country} = ${input.country} and ${where}`,
      );
    return row && row.lat !== null && row.lng !== null
      ? { lat: Number(row.lat), lng: Number(row.lng) }
      : null;
  }

  async function cached(provider: string, center: Center, input: SearchInput, types: string[]) {
    const t = schema.pickupPoint;
    const box = boundingBox(center, input.radius_km);
    const rows = await db
      .select()
      .from(t)
      .where(
        sql`${t.provider} = ${provider} and ${t.status} = 'active'
          and ${t.latitude} between ${box.minLat} and ${box.maxLat}
          and ${t.longitude} between ${box.minLng} and ${box.maxLng}
          ${input.country === undefined ? sql`` : sql`and ${t.country} = ${input.country}`}`,
      );
    const now = deps.now();
    return rows
      .map((row) => ({
        row,
        distance: haversineKm(center, { lat: Number(row.latitude), lng: Number(row.longitude) }),
      }))
      .filter(
        ({ row, distance }) =>
          distance <= input.radius_km &&
          (types.length === 0 || types.includes(row.type)) &&
          (input.cod !== true || row.services.cod === true) &&
          (input.is_24_7 !== true || row.is_24_7) &&
          (input.open_now !== true || isOpenAt(row, now)),
      )
      .sort(
        (a, b) => a.distance - b.distance || a.row.external_id.localeCompare(b.row.external_id),
      );
  }

  /** Whether the cache of an area is fresh enough to skip the live search. */
  async function fresh(provider: string, center: Center, radiusKm: number): Promise<boolean> {
    const t = schema.pickupPoint;
    const box = boundingBox(center, radiusKm);
    const [row] = await db
      .select({ seen: sql<Date | null>`max(${t.last_seen_at})` })
      .from(t)
      .where(
        sql`${t.provider} = ${provider}
          and ${t.latitude} between ${box.minLat} and ${box.maxLat}
          and ${t.longitude} between ${box.minLng} and ${box.maxLng}`,
      );
    const seen = row?.seen ? new Date(row.seen).getTime() : null;
    return seen !== null && deps.now().getTime() - seen < LIVE_SEARCH_STALE_MS;
  }

  async function search(input: SearchInput, context: OperationContext) {
    if ((input.lat === undefined) !== (input.lng === undefined)) {
      throw invalid(input.lat === undefined ? 'lat' : 'lng', 'required_with_coordinates');
    }
    const scope = await scopeOf(input);
    if (scope === null) return { center: { lat: input.lat ?? 0, lng: input.lng ?? 0 }, points: [] };
    const { provider, types } = scope;
    let center: Center | null =
      input.lat !== undefined && input.lng !== undefined
        ? { lat: input.lat, lng: input.lng }
        : null;
    center ??= await centroid(provider, input);
    const account = await liveAccount(provider, scope.account);
    const query = {
      ...(input.country === undefined ? {} : { country: input.country }),
      ...(input.postal_code === undefined ? {} : { postal_code: input.postal_code }),
      ...(input.city === undefined ? {} : { city: input.city }),
      radius_km: input.radius_km,
      ...(types.length === 0 ? {} : { types: adapterTypes(types) }),
      ...(input.cod === true ? { capabilities: ['cod'] } : {}),
      limit: Math.min(input.limit, ADAPTER_SEARCH_LIMIT),
    };
    if (center === null) {
      // No cached point near the postal code or city: the carrier places it (§8.13 fallback).
      if (account !== null && input.country !== undefined) {
        const points = await liveSearch(account, provider, query, context);
        if (points.length > 0) {
          center = {
            lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
            lng: points.reduce((sum, point) => sum + point.lng, 0) / points.length,
          };
        }
      }
      if (center === null) throw shippingError('GEOCODE_FAILED', 'postal_code');
    }
    let found = await cached(provider, center, input, types);
    if (
      found.length < input.limit &&
      account !== null &&
      input.country !== undefined &&
      !(await fresh(provider, center, input.radius_km))
    ) {
      await liveSearch(account, provider, { ...query, near: center }, context);
      found = await cached(provider, center, input, types);
    }
    return {
      center,
      points: found.slice(0, input.limit).map(({ row, distance }) => presentPoint(row, distance)),
    };
  }

  async function findAccount(environmentId: string, reference: string): Promise<AccountRow> {
    const id = decodePublicId('cra', reference);
    if (id === undefined) throw notFound('id');
    const [row] = await db
      .select()
      .from(schema.carrierAccount)
      .where(sql`${schema.carrierAccount.id} = ${id} and environment_id = ${environmentId}`)
      .limit(1)
      .for('update');
    if (!row) throw notFound('id');
    return row;
  }

  return {
    storefrontSearch: ((input, context) => search(input, context)) satisfies OperationHandler<
      typeof pickupPointsSearch
    >,
    adminSearch: ((input, context) => search(input, context)) satisfies OperationHandler<
      typeof pickupPointSearch
    >,

    get: (async (input) => {
      const parsed = parsePointId(input.id);
      if (!parsed) throw notFound('id');
      const row = await findPoint(parsed.provider, parsed.externalId);
      if (!row || row.status === 'removed') throw notFound('id');
      return presentPoint(row, null);
    }) satisfies OperationHandler<typeof pickupPointsGet>,

    sync: (async (input, context) => {
      const environment = environmentOf(context);
      const account = await findAccount(environment.id, input.id);
      if (!account.capabilities.pickup_points_sync) {
        throw shippingError('CAPABILITY_NOT_SUPPORTED', 'id', { capability: 'pickup_points_sync' });
      }
      const provider = providerOfCarrier(account.carrier);
      let countries = input.countries ?? [];
      if (countries.length === 0 && account.integration_connection_id !== null) {
        const info = await runtime.connectorInfo(account.integration_connection_id);
        countries = [...(info?.supportedCountries ?? [])];
      }
      if (countries.length === 0) throw invalid('countries', 'required');
      const full = input.full ?? false;
      const providers = new Set([provider]);
      let upserted = 0;
      let removed = 0;
      for (const country of countries) {
        let cursor: string | null = null;
        for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
          const request = {
            country,
            full,
            ...(cursor === null ? {} : { cursor }),
            ...(account.app_id === null
              ? {}
              : { carrier_account_id: encodePublicId('cra', account.id), mode: account.mode }),
          };
          const result = await runtime.call(account, 'sync_pickup_points', request, context, {
            appPoint: carrierSyncPickupPoints,
            background: true,
          });
          if (!result.ok) throw carrierFailure(result.error);
          const parsed = CarrierPickupPointPageSchema.safeParse(result.output);
          if (!parsed.success) {
            throw shippingError('CARRIER_UNAVAILABLE', undefined, { reason: 'invalid_response' });
          }
          const rows = parsed.data.points.map((point) =>
            pointValues(point, environment.id, provider, account.id),
          );
          for (const row of rows) providers.add(row.provider);
          upserted += await upsertPoints(rows);
          cursor = parsed.data.next_cursor ?? null;
          if (cursor === null) break;
        }
        if (full) {
          const t = schema.pickupPoint;
          const gone = await db
            .update(t)
            .set({ status: 'removed', version: sql`${t.version} + 1` })
            .where(
              sql`${t.carrier_account_id} = ${account.id} and ${t.country} = ${country}
                and ${t.status} <> 'removed' and ${t.last_seen_at} < now()
                and ${t.provider} in (${sql.join(
                  [...providers].map((value) => sql`${value}`),
                  sql`, `,
                )})`,
            )
            .returning({ id: t.id });
          removed += gone.length;
        }
      }
      const summary = {
        carrier_account_id: encodePublicId('cra', account.id),
        provider,
        countries,
        upserted,
        removed,
      };
      await writeAudit(deps.audit, context, {
        operation: 'carrier_account.sync_pickup_points',
        action: 'update',
        resource: { type: 'carrier_account', id: account.id, display: account.name },
        after: summary,
      });
      await emit(context, 'pickup_point.sync_completed', account.id, summary);
      return summary;
    }) satisfies OperationHandler<typeof carrierAccountSyncPickupPoints>,
  };
}
