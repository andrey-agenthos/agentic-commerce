import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_STORE_VARIANTS,
  type PickupPoint as PickupPointOutput,
  type inventoryFulfillableWarehouses,
  type inventoryPickupPoints,
  type variantAvailabilityByStore,
} from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { channelTag, resolveStorefrontChannel } from '../storefront/channel.js';
import { shopperView } from './availability-rules.js';
import type { InventoryDependencies } from './ports.js';
import { pickupService, type PickupPoint, type PickupWarehouse } from './pickup.js';
import { channelIdOf, variantIds } from './reservation.handlers.js';
import { refId } from './stock-locks.js';

// F10 §9.9, §9.10 click & collect operations (slice F10.13): public ids in, uuids to the service.

export function presentPickupWarehouse(warehouse: PickupWarehouse) {
  return {
    id: encodePublicId('wh', warehouse.id),
    name: warehouse.name,
    slug: warehouse.slug,
    address: warehouse.address,
    latitude: warehouse.latitude,
    longitude: warehouse.longitude,
    opening_hours: warehouse.openingHours as Record<string, unknown>,
    pickup_instructions: warehouse.pickupInstructions,
    timezone: warehouse.timezone,
    click_and_collect_option: warehouse.option,
  };
}

export function presentPickupPoint(point: PickupPoint): PickupPointOutput {
  return {
    warehouse: presentPickupWarehouse(point.warehouse),
    is_available: point.isAvailable,
    ready_at: point.readyAt ? point.readyAt.toISOString() : null,
    readiness: point.readiness,
    distance_km: point.distanceKm,
  };
}

/** The instant an operation evaluates at: `at` or now. */
function instantOf(at: string | undefined): Date {
  return at === undefined ? new Date() : new Date(at);
}

export function pickupHandlers(deps: InventoryDependencies) {
  const service = pickupService(deps);

  return {
    service,

    pickupPoints: (async (input, context) => {
      const environment = environmentOf(context);
      const ids = await variantIds(
        environment.id,
        input.lines.map((line, index) => ({
          ref: line.variant_id,
          field: `lines.${String(index)}.variant_id`,
        })),
      );
      const points = await service.pickupPoints({
        channelId: channelIdOf(input.channel_id),
        lines: input.lines.map((line, index) => ({
          variantId: ids[index] as string,
          quantity: line.quantity,
        })),
        checkoutId:
          input.checkout_id === undefined
            ? undefined
            : refId('chk', input.checkout_id, 'checkout_id'),
        near: input.near,
        locale: input.locale,
        now: instantOf(input.at),
      });
      return { items: points.map(presentPickupPoint) };
    }) satisfies OperationHandler<typeof inventoryPickupPoints>,

    fulfillableWarehouses: (async (input, context) => {
      const environment = environmentOf(context);
      const lines = input.lines ?? [];
      const ids = await variantIds(
        environment.id,
        lines.map((line, index) => ({
          ref: line.variant_id,
          field: `lines.${String(index)}.variant_id`,
        })),
      );
      const found = await service.fulfillableWarehouses({
        channelId: channelIdOf(input.channel_id),
        destination: input.destination,
        lines: lines.map((line, index) => ({
          variantId: ids[index] as string,
          quantity: line.quantity,
        })),
        checkoutId:
          input.checkout_id === undefined
            ? undefined
            : refId('chk', input.checkout_id, 'checkout_id'),
      });
      return {
        items: found.warehouses.map((entry) => ({
          warehouse_id: encodePublicId('wh', entry.warehouseId),
          can_fulfill_all: entry.canFulfillAll,
          missing: entry.missing.map((id) => encodePublicId('var', id)),
        })),
        needs_stock: found.needsStock,
      };
    }) satisfies OperationHandler<typeof inventoryFulfillableWarehouses>,

    availabilityByStore: (async (input, context) => {
      const channel = await resolveStorefrontChannel(context, {
        channel: input.channel,
        locale: input.locale,
      });
      const refs = [
        ...new Set(
          input.variant_ids
            .split(',')
            .map((ref) => ref.trim())
            .filter(Boolean),
        ),
      ];
      if (refs.length === 0 || refs.length > MAX_STORE_VARIANTS) {
        throw new ApiError({
          code: 'INVALID',
          field: 'variant_ids',
          details: { max: MAX_STORE_VARIANTS },
        });
      }
      const decoded = refs.map((ref) => decodePublicId('var', ref));
      const known = decoded.filter((id): id is string => id !== undefined);
      const near =
        input.latitude !== undefined && input.longitude !== undefined
          ? { latitude: input.latitude, longitude: input.longitude }
          : undefined;
      const found = await service.availabilityByStore({
        channelId: channel.id,
        variantIds: known,
        near,
        country: input.country,
        radiusKm: input.radius_km ?? 50,
        locale: channel.locale,
      });
      context.cache
        ?.tag(channelTag(channel.id), ...known.map((id) => encodePublicId('var', id)))
        .maxAge(60);
      const byId = new Map(found.items.map((item) => [item.variantId, item]));
      return {
        items: refs.map((ref, index) => {
          const id = decoded[index];
          const item = id === undefined ? undefined : byId.get(id);
          return {
            variant_id: ref,
            stores: (item?.stores ?? []).map((store) => {
              const view = shopperView(
                store.result.computed,
                store.displayMode,
                store.result.maxQuantityPerOrder,
              );
              return {
                warehouse: {
                  ...presentPickupWarehouse(store.point),
                  distance_km: store.distanceKm,
                },
                stock_status: view.stock_status,
                is_available: view.is_available,
                quantity_available: view.quantity_available,
                ready_in_minutes: store.readyInMinutes,
              };
            }),
          };
        }),
      };
    }) satisfies OperationHandler<typeof variantAvailabilityByStore>,
  };
}
