import { decodePublicId, encodePublicId, type deliverySimulate } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { zonesForMethods } from './coverage.js';
import {
  buildProfile,
  billableWeight,
  computePrice,
  eligibility,
  type MethodCfg,
  type ProfileItem,
  type Reason,
} from './engine.js';
import {
  amount,
  currencyDecimals,
  findChannelRef,
  idList,
  loadMethodConfigs,
  shmId,
  shzId,
  type MethodRow,
} from './method-data.js';
import { formatDecimal, roundCurrency } from './money.js';
import type { ShippingDependencies } from './ports.js';
import { loadPackages, presentPacking } from './packages/package-data.js';
import { deliveryOptionsService, presentEstimate } from './delivery-options.js';

// F17 §8.4–8.6, §9.5 `delivery.simulate` (slice F17.2): which methods a cart can use for a
// destination, why the others are not offered, and what each costs. Read-only. Estimates, pickup
// point and local delivery area checks follow in F17.9 and F17.12; estimates are F17.4 (§8.9);
// each method carries its packing (§8.7, F17.5).

export function deliveryHandlers(deps: ShippingDependencies) {
  const options = deliveryOptionsService(deps);
  return {
    simulate: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await findChannelRef(input.channel_id, 'channel_id');
      const decimals = await currencyDecimals(channel.currency);
      const destination = {
        country: input.destination.country.toUpperCase(),
        country_area: input.destination.country_area ?? null,
        postal_code: input.destination.postal_code ?? null,
      };
      const subtotal = amount(input.subtotal ?? '0', decimals, 'subtotal');

      const wanted = new Map<string, number>();
      for (const [index, line] of input.lines.entries()) {
        const id = decodePublicId('var', line.variant_id);
        if (id === undefined) throw notFound(`lines[${String(index)}].variant_id`);
        wanted.set(id, (wanted.get(id) ?? 0) + line.quantity);
      }
      const variants = await deps.catalog.variants([...wanted.keys()]);
      const items: ProfileItem[] = [];
      for (const [index, line] of input.lines.entries()) {
        const id = decodePublicId('var', line.variant_id) as string;
        const variant = variants.get(id);
        if (!variant) throw notFound(`lines[${String(index)}].variant_id`);
        if (!variant.requires_shipping) continue;
        items.push({
          product_id: variant.product_id,
          variant_id: variant.variant_id,
          quantity: line.quantity,
          weight: variant.weight,
          dims: variant.dims,
        });
      }
      const profile = buildProfile(items, subtotal, await loadPackages());
      const packing = (weight: bigint) => ({
        actual_weight_grams: formatDecimal(profile.actual_weight, 3),
        billable_weight_grams: formatDecimal(weight, 3),
        unit_count: profile.unit_count,
        line_count: profile.line_count,
        dimensions_unknown: profile.dimensions_unknown,
        subtotal: formatDecimal(subtotal, decimals),
      });
      const empty = {
        channel_id: encodePublicId('chn', channel.id),
        currency: channel.currency,
        requires_shipping: profile.requires_shipping,
        zone_ids: [] as string[],
        default_zone_used: false,
        no_zone: false,
        methods: [] as SimulatedMethod[],
        options: [] as SimulatedMethod[],
        packing: packing(profile.actual_weight),
      };
      if (!profile.requires_shipping) return empty;

      const zones = await zonesForMethods(channel.id, destination);
      if (zones.length === 0) return { ...empty, no_zone: true };
      const zoneName = new Map(zones.map((zone) => [zone.id, zone.name]));
      // §8.9 (F17.4): the source warehouse calendar decides the promised dates, at `at` or now.
      const now = input.at ? new Date(input.at) : new Date();
      const source = await options.sourceOf(
        {
          channelId: channel.id,
          currency: channel.currency,
          decimals,
          destination,
          lines: items.map((item) => ({ variantId: item.variant_id, quantity: item.quantity })),
          subtotal,
          now,
        },
        items.map((item) => ({ variantId: item.variant_id, quantity: item.quantity })),
      );
      const rows = await db
        .select()
        .from(schema.shippingMethod)
        .where(
          sql`${schema.shippingMethod.environment_id} = ${environment.id}
            and ${schema.shippingMethod.shipping_zone_id} in (${idList(zones.map((zone) => zone.id))})`,
        )
        .orderBy(schema.shippingMethod.sort, schema.shippingMethod.name);
      const configs = new Map(
        (await loadMethodConfigs(rows, channel.id)).map((config) => [config.id, config]),
      );

      const money = (units: bigint) => ({
        amount: formatDecimal(units, decimals),
        currency: channel.currency,
      });
      const evaluate = (row: MethodRow, cfg: MethodCfg): SimulatedMethod => {
        const base = {
          method_id: shmId(row.id),
          zone_id: shzId(row.shipping_zone_id),
          zone_name: zoneName.get(row.shipping_zone_id) ?? '',
          name: row.name,
          fulfillment_type: row.fulfillment_type,
          rate_type: row.rate_type,
          estimate: null,
          packing: presentPacking(profile, cfg),
        };
        const refused = (reason: Reason): SimulatedMethod => ({
          ...base,
          offered: false,
          reason_code: reason.code,
          reason_details: reason.details ?? null,
          price: null,
          original_price: null,
          is_free_by_threshold: false,
        });
        if (!row.is_active) return refused({ code: 'METHOD_INACTIVE' });
        const reason = eligibility(cfg, destination, profile);
        if (reason) return refused(reason);
        const estimate = presentEstimate(options.estimateFor(row, source.calendars, now));
        const priced = computePrice(cfg, destination, profile, decimals);
        if (!priced.ok) {
          const fallback = cfg.listing?.fallback_price ?? null;
          if (fallback === null) return refused({ code: priced.code });
          return {
            ...base,
            offered: true,
            reason_code: null,
            reason_details: null,
            price: money(roundCurrency(fallback, decimals)),
            original_price: null,
            is_free_by_threshold: false,
            estimate,
          };
        }
        return {
          ...base,
          offered: true,
          reason_code: null,
          reason_details: null,
          price: money(priced.amount),
          original_price: priced.free_applied ? money(priced.amount_before_free) : null,
          is_free_by_threshold: priced.free_applied,
          estimate,
        };
      };

      const methods: SimulatedMethod[] = [];
      let billable = profile.actual_weight;
      for (const row of rows) {
        const cfg = configs.get(row.id);
        if (!cfg) continue;
        const evaluated = evaluate(row, cfg);
        if (evaluated.offered && cfg.use_dimensional_weight) {
          const weight = billableWeight(cfg, profile);
          if (weight > billable) billable = weight;
        }
        methods.push(evaluated);
      }
      return {
        ...empty,
        zone_ids: zones.map((zone) => shzId(zone.id)),
        default_zone_used: zones[0]?.is_default ?? false,
        methods,
        options: methods.filter((method) => method.offered),
        packing: packing(billable),
      };
    }) satisfies OperationHandler<typeof deliverySimulate>,
  };
}

type SimulatedMethod = Awaited<
  ReturnType<OperationHandler<typeof deliverySimulate>>
>['methods'][number];

export { invalid };
