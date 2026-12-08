import {
  ApiError,
  assertExpectedVersion,
  GIFT_CARD_SETTING_FIELDS,
  STORE_CREDIT_SETTING_FIELDS,
  type DiscountSettings,
  type discountSettingsGet,
  type discountSettingsUpdate,
} from '@commerce/contracts';
import { omit } from './util.js';
import { db, eq, schema, sql } from '@commerce/db';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { DiscountDependencies } from './ports.js';
import { enqueueAllPrices } from './refresh-queue.js';

// F13 §5.19, §9.6 `discount_settings`: one row per environment, created with its defaults on first use.

type Row = schema.DiscountSettingsRow;
type UpdateInput = Parameters<OperationHandler<typeof discountSettingsUpdate>>[0];

const RANGES: Record<string, [number, number]> = {
  max_codes_per_checkout: [1, 5],
  voucher_reservation_ttl_minutes: [5, 1440],
  near_miss_max_gap_percent: [1, 100],
  near_miss_max_hints: [0, 10],
  exclusive_scenario_limit: [1, 10],
  gift_card_code_length: [12, 32],
  gift_card_expiry_period_value: [1, 3650],
  gift_card_min_expiry_months: [0, 120],
  promotional_gift_card_expiry_months: [1, 120],
  balance_check_rate_limit_per_ip_per_hour: [5, 200],
  store_credit_default_expiry_months: [1, 120],
  store_credit_refund_expiry_months: [1, 120],
};
const MAX_EXPIRY_YEARS = 10;
const UNIT_DAYS = { day: 1, week: 7, month: 31, year: 366 } as const;

export const SETTINGS_FIELDS = [
  'max_codes_per_checkout',
  'voucher_reservation_ttl_minutes',
  'release_redemption_on_order_cancel',
  'keep_inactive_codes_attached',
  'near_miss_max_gap_percent',
  'near_miss_max_hints',
  'exclusive_scenario_limit',
  'catalogue_price_cache_enabled',
  ...GIFT_CARD_SETTING_FIELDS,
  ...STORE_CREDIT_SETTING_FIELDS,
] as const;

/** The settings row of the environment, created with the defaults of §5.19 when it is missing. */
export async function loadSettings(environmentId: string): Promise<Row> {
  await db
    .insert(schema.discountSettings)
    .values({ environment_id: environmentId })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(schema.discountSettings)
    .where(eq(schema.discountSettings.environment_id, environmentId))
    .limit(1);
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return row;
}

export function presentSettings(row: Row): DiscountSettings {
  const rest = omit(row, 'environment_id', 'updated_by_type', 'updated_by_id');
  return {
    ...rest,
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

function checkMoneyMap(field: string, value: Record<string, string>) {
  for (const [currency, amount] of Object.entries(value)) {
    if (!/^[A-Z]{3}$/.test(currency)) throw invalid(field, 'invalid_currency');
    if (!/^\d{1,15}(\.\d{1,4})?$/.test(amount)) throw invalid(field, 'invalid_amount');
  }
}

function validate(
  patch: Record<string, unknown>,
  current: Row,
): Partial<typeof schema.discountSettings.$inferInsert> {
  const out: Record<string, unknown> = {};
  for (const field of SETTINGS_FIELDS) {
    if (!(field in patch) || patch[field] === undefined) continue;
    const value = patch[field];
    const range = RANGES[field];
    if (range && value !== null) {
      const n = value as number;
      if (!Number.isInteger(n) || n < range[0] || n > range[1])
        throw invalid(field, 'out_of_range');
    }
    out[field] = value;
  }
  if ('gift_card_code_prefix' in out && out['gift_card_code_prefix'] !== null) {
    if (!/^[A-Z0-9]{1,6}$/.test(out['gift_card_code_prefix'] as string)) {
      throw invalid('gift_card_code_prefix', 'invalid_prefix');
    }
  }
  if (
    'gift_card_code_group_size' in out &&
    ![0, 4, 5].includes(Number(out['gift_card_code_group_size']))
  ) {
    throw invalid('gift_card_code_group_size', 'out_of_range');
  }
  for (const field of [
    'gift_card_open_amount_limits',
    'gift_card_max_balance',
    'store_credit_adjust_approval_threshold',
  ] as const) {
    if (!(field in out)) continue;
    const value = out[field] as Record<string, unknown>;
    if (field === 'gift_card_open_amount_limits') {
      for (const [currency, limits] of Object.entries(value)) {
        const { min, max } = limits as { min: string; max: string };
        checkMoneyMap(field, { [currency]: min });
        checkMoneyMap(field, { [currency]: max });
        if (Number(min) > Number(max)) throw invalid(field, 'range_inverted');
      }
    } else checkMoneyMap(field, value as Record<string, string>);
  }
  if ('gift_card_expiry_reminder_days' in out) {
    const days = out['gift_card_expiry_reminder_days'] as number[];
    if (days.length > 5 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 365)) {
      throw invalid('gift_card_expiry_reminder_days', 'out_of_range');
    }
  }
  if ('store_credit_reason_codes' in out) {
    const codes = out['store_credit_reason_codes'] as { code: string; label: string }[];
    if (codes.length > 50) throw invalid('store_credit_reason_codes', 'too_many');
    const seen = new Set<string>();
    for (const entry of codes) {
      if (
        !/^[a-z][a-z0-9_]{0,63}$/.test(entry.code) ||
        entry.label.length === 0 ||
        entry.label.length > 100
      ) {
        throw invalid('store_credit_reason_codes', 'invalid_entry');
      }
      if (seen.has(entry.code)) throw invalid('store_credit_reason_codes', 'duplicate');
      seen.add(entry.code);
    }
  }
  // The resulting expiry must be consistent (§5.19): a period needs a value, a fixed date a date,
  // the total is at most 10 years.
  const type = (out['gift_card_expiry_type'] ?? current.gift_card_expiry_type) as string;
  const value = (out['gift_card_expiry_period_value'] ?? current.gift_card_expiry_period_value) as
    number | null;
  const unit = (out['gift_card_expiry_period_unit'] ??
    current.gift_card_expiry_period_unit ??
    'month') as keyof typeof UNIT_DAYS;
  const fixed =
    'gift_card_expiry_fixed_date' in out
      ? out['gift_card_expiry_fixed_date']
      : current.gift_card_expiry_fixed_date;
  if (type === 'period') {
    if (value === null) throw invalid('gift_card_expiry_period_value', 'required');
    if (value * UNIT_DAYS[unit] > MAX_EXPIRY_YEARS * 366)
      throw invalid('gift_card_expiry_period_value', 'too_long');
  }
  if (type === 'fixed_date') {
    if (fixed === null || fixed === undefined)
      throw invalid('gift_card_expiry_fixed_date', 'required');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fixed as string) || Number.isNaN(Date.parse(fixed as string))) {
      throw invalid('gift_card_expiry_fixed_date', 'invalid_date');
    }
  }
  return out;
}

function requireFieldPermissions(patch: Record<string, unknown>, context: OperationContext) {
  const touches = (fields: readonly string[]) => fields.some((field) => patch[field] !== undefined);
  const missing: string[] = [];
  if (touches(GIFT_CARD_SETTING_FIELDS) && !context.principal.permissions.has('gift_cards:write')) {
    missing.push('gift_cards:write');
  }
  if (
    touches(STORE_CREDIT_SETTING_FIELDS) &&
    !context.principal.permissions.has('store_credit:write')
  ) {
    missing.push('store_credit:write');
  }
  if (missing.length > 0) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: missing } });
  }
}

export function settingsHandlers(deps: DiscountDependencies) {
  return {
    get: (async (_input, context) =>
      presentSettings(await loadSettings(environmentOf(context).id))) satisfies OperationHandler<
      typeof discountSettingsGet
    >,

    update: (async (input: UpdateInput, context) => {
      const environment = environmentOf(context);
      await loadSettings(environment.id);
      const [current] = await db
        .select()
        .from(schema.discountSettings)
        .where(eq(schema.discountSettings.environment_id, environment.id))
        .for('update');
      if (!current) throw new ApiError({ code: 'INTERNAL' });
      assertExpectedVersion(current.version, input.expected_version);
      const patch = omit(input, 'expected_version');
      requireFieldPermissions(patch, context);
      const changes = validate(patch, current);
      const [updated] = await db
        .update(schema.discountSettings)
        .set({
          ...changes,
          version: sql`${schema.discountSettings.version} + 1`,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.discountSettings.environment_id, environment.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'discount_settings.update',
        action: 'update',
        resource: { type: 'discount_settings', id: environment.id, display: 'Discount settings' },
        before: current,
        after: updated,
      });
      const diff = diffFields(current, updated, SETTINGS_FIELDS);
      // §8.12.3: switching the price cache on or off rebuilds it (F13.4).
      if ('catalogue_price_cache_enabled' in diff) await enqueueAllPrices();
      if (Object.keys(diff).length > 0) {
        await emit(
          context,
          'discount_settings.updated',
          environment.id,
          presentSettings(updated),
          diff,
        );
      }
      return presentSettings(updated);
    }) satisfies OperationHandler<typeof discountSettingsUpdate>,
  };
}
