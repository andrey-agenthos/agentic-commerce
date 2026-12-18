import {
  ApiError,
  CHANNEL_CHECKOUT_SETTINGS_FIELDS,
  assertExpectedVersion,
  encodePublicId,
  type ChannelCheckoutSettings,
  type channelCheckoutSettingsGet,
  type channelCheckoutSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { findChannel } from '../orders/support.js';
import type { CheckoutDependencies } from './ports.js';
import { loadCheckoutSettings, type CheckoutSettings } from './settings.js';
import { keyAllowsChannel } from './store.js';
import { formatDecimal } from '../taxes/engine/money.js';
import { unitsOf } from './pricing/steps.js';

// F15 §9.4 `channel_checkout_settings.get` / `.update` (slice F15.13): the §5.6 settings of one
// channel. Every write bumps `version`, which is a price-hash input, so checkouts pick changes up
// at their next recalculation. Gift wrap (needs F15.12's gift-wrap lines) and the PO customer
// groups are not writable yet.

const AMOUNTS = new Set([
  'minimum_order_amount',
  'maximum_order_amount',
  'abandonment_min_value_amount',
]);

const two = (value: string) => formatDecimal(unitsOf(value), 2);

export function presentCheckoutSettings(row: CheckoutSettings): ChannelCheckoutSettings {
  const out: Record<string, unknown> = { channel_id: encodePublicId('chn', row.channel_id) };
  const values = row as unknown as Record<string, unknown>;
  for (const key of CHANNEL_CHECKOUT_SETTINGS_FIELDS) {
    const value = values[key];
    if (value instanceof Date) out[key] = value.toISOString();
    else if (AMOUNTS.has(key)) out[key] = typeof value === 'string' ? two(value) : null;
    else if (key === 'price_change_threshold_percent') out[key] = String(Number(value));
    else out[key] = value;
  }
  out['version'] = row.version;
  out['updated_at'] = row.updated_at.toISOString();
  return out as ChannelCheckoutSettings;
}

async function channelOf(context: OperationContext, ref: string) {
  environmentOf(context);
  const channel = await findChannel(ref);
  if (!(await keyAllowsChannel(context, channel.id))) throw invalid('channel_id', 'not_found');
  return channel;
}

export function checkoutSettingsHandlers(deps: CheckoutDependencies) {
  const get: OperationHandler<typeof channelCheckoutSettingsGet> = async (input, context) => {
    const channel = await channelOf(context, input.channel_id);
    return presentCheckoutSettings(await loadCheckoutSettings(channel.id));
  };

  const update: OperationHandler<typeof channelCheckoutSettingsUpdate> = async (input, context) => {
    const channel = await channelOf(context, input.channel_id);
    await loadCheckoutSettings(channel.id);
    const [current] = await db
      .select()
      .from(schema.channelCheckoutSettings)
      .where(eq(schema.channelCheckoutSettings.channel_id, channel.id))
      .for('update');
    if (!current) throw new ApiError({ code: 'INTERNAL' });
    if (input.expected_version !== undefined) {
      assertExpectedVersion(current.version, input.expected_version);
    }
    const changes: Record<string, unknown> = {};
    const given = input as Record<string, unknown>;
    for (const key of CHANNEL_CHECKOUT_SETTINGS_FIELDS) {
      const value = given[key];
      if (value === undefined) continue;
      changes[key] =
        key === 'auto_complete_cutoff_at' && typeof value === 'string' ? new Date(value) : value;
    }
    const merged: CheckoutSettings = { ...current, ...changes };
    // §5.6 cross-field rules.
    if (
      merged.minimum_order_amount !== null &&
      merged.maximum_order_amount !== null &&
      unitsOf(merged.maximum_order_amount) <= unitsOf(merged.minimum_order_amount)
    ) {
      throw invalid('maximum_order_amount', 'not_above_minimum');
    }
    if (merged.terms_mode === 'checkbox_required' && merged.terms_version === null) {
      throw invalid('terms_version', 'required');
    }
    if (Number(merged.price_change_threshold_percent) > 100) {
      throw invalid('price_change_threshold_percent', 'out_of_range');
    }
    const [updated] = await db
      .update(schema.channelCheckoutSettings)
      .set({
        ...(changes as Partial<typeof schema.channelCheckoutSettings.$inferInsert>),
        version: sql`${schema.channelCheckoutSettings.version} + 1`,
        updated_at: new Date(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.channelCheckoutSettings.channel_id, channel.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: 'channel_checkout_settings.update',
      action: 'update',
      resource: { type: 'channel_checkout_settings', id: channel.id, display: channel.name },
      before: current,
      after: updated,
    });
    const diff = diffFields(
      presentCheckoutSettings(current),
      presentCheckoutSettings(updated),
      CHANNEL_CHECKOUT_SETTINGS_FIELDS,
    );
    if (Object.keys(diff).length > 0) {
      await emit(
        context,
        'channel_checkout_settings.updated',
        channel.id,
        { channel_id: encodePublicId('chn', channel.id), version: updated.version },
        diff,
      );
    }
    return presentCheckoutSettings(updated);
  };

  return { get, update };
}
