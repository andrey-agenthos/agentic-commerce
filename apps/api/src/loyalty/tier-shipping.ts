import {
  decodePublicId,
  encodePublicId,
  loyaltyError,
  promotionActivate,
  promotionArchive,
  promotionCreate,
  promotionEnd,
  promotionGet,
  promotionResume,
  promotionUnarchive,
  promotionUnschedule,
  promotionUpdate,
  type Operation,
  type Promotion,
} from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import type { LoyaltyChannels } from './ports.js';
import { serviceCall } from './service-call.js';

// F20 §5.3 benefits.free_shipping, BR-F20-46 (slice F20.7): each tier with free shipping has
// one F13 shipping promotion, 100 % off, for the members of that tier (`eligible_loyalty_tier_ids`,
// the engine reads the member's tier at pricing time). F20 creates, updates, re-activates and
// archives it through F13's own operations in the tier's transaction; the tier keeps its id.

type TierRow = typeof schema.loyaltyTier.$inferSelect;

type FreeShipping = {
  enabled: boolean;
  channel_ids?: string[];
  min_order_amount?: Record<string, string>;
  shipping_method_ids?: string[];
};

/** The F13 `external_reference` of a tier's promotion; F13's UI shows it as managed by loyalty. */
export const tierShippingReference = (tierId: string) =>
  `loyalty_tier_free_shipping:${encodePublicId('ltr', tierId)}`;

const freeShippingOf = (tier: TierRow): FreeShipping | null => {
  const value = (tier.benefits as { free_shipping?: FreeShipping }).free_shipping;
  return value?.enabled ? value : null;
};

/**
 * The channels of the benefit (raw ids), else every channel the program is enabled in. A channel
 * the environment does not have fails the tier write.
 */
async function channelsOf(
  channels: LoyaltyChannels,
  environmentId: string,
  tier: TierRow,
  benefit: FreeShipping,
): Promise<string[]> {
  if (benefit.channel_ids && benefit.channel_ids.length > 0) {
    const ids: string[] = [];
    for (const ref of benefit.channel_ids) {
      const id = await channels.resolve(environmentId, ref);
      if (!id) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'benefits.free_shipping.channel_ids', {
          reason: 'channel_not_found',
        });
      }
      ids.push(id);
    }
    return [...new Set(ids)];
  }
  const rows = await db
    .select({ channel_id: schema.loyaltyProgramChannel.channel_id })
    .from(schema.loyaltyProgramChannel)
    .where(
      and(
        eq(schema.loyaltyProgramChannel.program_id, tier.program_id),
        eq(schema.loyaltyProgramChannel.is_enabled, true),
      ),
    );
  return rows.map((row) => row.channel_id);
}

/**
 * Brings the tier's F13 promotion in line with `benefits.free_shipping` and the tier's status:
 * created or updated and live while the tier is active with the benefit on, archived otherwise.
 * Returns the promotion id to keep on the tier (raw uuid), or null when there is none.
 */
export async function syncTierFreeShipping(
  deps: { handlers: OperationHandlers; channels: LoyaltyChannels },
  context: OperationContext,
  environmentId: string,
  tier: TierRow,
): Promise<string | null> {
  const { handlers } = deps;
  const call = <O extends Operation>(operation: O, input: z.input<O['input']>) =>
    serviceCall(handlers, operation, input, context, {
      grant: ['discounts:write', 'discounts:publish'],
      fail: (failure) =>
        loyaltyError('LOYALTY_TIER_INVALID', 'benefits.free_shipping', {
          reason: 'free_shipping_promotion',
          operation: operation.name,
          ...(failure?.code ? { code: failure.code } : {}),
        }),
    });
  const benefit = tier.status === 'active' ? freeShippingOf(tier) : null;
  let current: Promotion | null = null;
  if (tier.free_shipping_promotion_id) {
    const gone = new Error('promotion_gone');
    try {
      current = await serviceCall(
        handlers,
        promotionGet,
        { id: encodePublicId('prm', tier.free_shipping_promotion_id) },
        context,
        {
          fail: (failure) =>
            failure?.code === 'NOT_FOUND'
              ? gone
              : loyaltyError('LOYALTY_TIER_INVALID', 'benefits.free_shipping', {
                  reason: 'free_shipping_promotion',
                  operation: promotionGet.name,
                }),
        },
      );
    } catch (error) {
      // Deleted in F13 (the column was not yet cleared): a new one is created below.
      if (error !== gone) throw error;
    }
  }

  if (!benefit) {
    if (!current) return null;
    let status = current.status;
    if (status === 'active') status = (await call(promotionEnd, { id: current.id })).status;
    if (status === 'scheduled') {
      status = (await call(promotionUnschedule, { id: current.id })).status;
    }
    if (status !== 'archived') await call(promotionArchive, { id: current.id });
    return tier.free_shipping_promotion_id;
  }

  const channelIds = await channelsOf(deps.channels, environmentId, tier, benefit);
  if (channelIds.length === 0) {
    throw loyaltyError('LOYALTY_TIER_INVALID', 'benefits.free_shipping.channel_ids', {
      reason: 'no_channels',
    });
  }
  // A `subtotal` leaf is false for a currency it does not name (§8.3), so with any minimum every
  // channel currency gets one, 0 where the benefit sets none.
  const asked = Object.entries(benefit.min_order_amount ?? {}).filter(
    ([, amount]) => Number(amount) > 0,
  );
  const currencies = [
    ...new Set((await deps.channels.currencies(environmentId, channelIds)).values()),
  ];
  const minimum =
    asked.length === 0
      ? []
      : currencies.map((currency): [string, string] => [
          currency,
          asked.find(([code]) => code === currency)?.[1] ?? '0',
        ]);
  const fields = {
    name: tier.name,
    eligible_loyalty_tier_ids: [encodePublicId('ltr', tier.id)],
    requires_login: true,
    show_on_storefront: false,
    near_miss_enabled: asked.length > 0,
    external_reference: tierShippingReference(tier.id),
    private_metadata: { managed_by: 'loyalty' },
    rules: [
      {
        reward_type: 'shipping_discount' as const,
        reward_value_type: 'percentage' as const,
        reward_value: 100,
        order_predicate:
          minimum.length > 0
            ? {
                field: 'subtotal',
                op: 'gte',
                value: { by_currency: Object.fromEntries(minimum) },
              }
            : null,
        shipping_method_ids: benefit.shipping_method_ids ?? [],
        channels: channelIds.map((id) => ({ channel_id: encodePublicId('chn', id) })),
      },
    ],
  };

  if (!current) {
    const created = await call(promotionCreate, { type: 'shipping', ...fields, activate: true });
    return decodePublicId('prm', created.id) ?? null;
  }
  let status = current.status;
  if (status === 'archived') status = (await call(promotionUnarchive, { id: current.id })).status;
  await call(promotionUpdate, { id: current.id, ...fields, rules_mode: 'replace' });
  if (status === 'draft') await call(promotionActivate, { id: current.id });
  else if (status === 'paused' || status === 'ended') {
    await call(promotionResume, { id: current.id });
  }
  return tier.free_shipping_promotion_id;
}
