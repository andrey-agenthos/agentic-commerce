import {
  CarrierAdapterLabelSchema,
  CarrierAdapterPickupPointSchema,
  CarrierAdapterVoidSchema,
  CarrierAdapterRatesSchema,
  CarrierAdapterServiceSchema,
  CarrierPickupPointPageSchema,
  CarrierTrackingPageSchema,
} from '@commerce/contracts';
import { z } from 'zod';
import type { AdapterContracts, MethodContract } from './adapters.js';

// F24 §9.6.3 the shipping carrier contract (category `shipping`, consumer F17). Slice F17.7
// registers the method set with the outputs F17 reads; label, rate and tracking outputs are
// validated by their slices (F17.8, F17.10, F17.11) when they start calling them.

export const ListServicesOutput = z.object({
  services: z.array(CarrierAdapterServiceSchema).max(100),
});

export const SHIPPING_METHOD_CONTRACTS: Record<string, MethodContract> = {
  list_services: { timeoutMs: 10_000, effect: 'read', output: ListServicesOutput },
  /** F17.8: live rates on the checkout path (`{ship_from, ship_to, packages, declared_value, services?, ship_date?}`). */
  get_rates: {
    capability: 'rates.quote',
    timeoutMs: 8_000,
    effect: 'read',
    syncPath: true,
    output: CarrierAdapterRatesSchema,
  },
  search_pickup_points: {
    capability: 'pickup_points.search',
    timeoutMs: 5_000,
    effect: 'read',
    output: CarrierPickupPointPageSchema,
  },
  get_pickup_point: {
    capability: 'pickup_points.get',
    timeoutMs: 5_000,
    effect: 'read',
    output: CarrierAdapterPickupPointSchema,
  },
  /** F17.9: one page of the directory of a country (`{country, cursor?, full}`). */
  sync_pickup_points: {
    capability: 'pickup_points.sync',
    timeoutMs: 30_000,
    effect: 'read',
    output: CarrierPickupPointPageSchema,
  },
  /** F17.10: a label (§8.14); idempotent by the call's idempotency key. */
  purchase_label: {
    capability: 'labels.purchase',
    timeoutMs: 30_000,
    effect: 'write',
    output: CarrierAdapterLabelSchema,
  },
  void_label: {
    capability: 'labels.void',
    timeoutMs: 15_000,
    effect: 'write',
    output: CarrierAdapterVoidSchema,
  },
  create_return_label: { capability: 'labels.return', timeoutMs: 30_000, effect: 'write' },
  schedule_pickup: { capability: 'pickups.schedule', timeoutMs: 15_000, effect: 'write' },
  close_manifest: { capability: 'manifest.close', timeoutMs: 30_000, effect: 'write' },
  subscribe_tracking: { timeoutMs: 10_000, effect: 'write' },
  /** F17.11: tracking of up to 50 numbers (`{tracking_numbers}`). */
  poll_tracking: {
    capability: 'tracking.poll',
    timeoutMs: 20_000,
    effect: 'read',
    output: CarrierTrackingPageSchema,
  },
};

/** Registers the shipping category's methods (F24 §9.6.3) on the runtime's contracts. */
export function defineShippingContract(contracts: AdapterContracts): AdapterContracts {
  return contracts.defineCategory('shipping', SHIPPING_METHOD_CONTRACTS);
}
