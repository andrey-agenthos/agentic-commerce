import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  type ChannelOrderSettings,
  type channelOrderSettingsGet,
  type channelOrderSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type {
  ChannelSettingsProvider,
  DeleteBlocker,
  SettingsValues,
} from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { OrderDependencies } from './ports.js';
import { actorColumns, chnId, emitOrder, findChannel, iso } from './support.js';

// F18 §5.14 channel order settings (slice F18.1): the 1:1 row F05 creates with every channel
// (`ChannelSettingsProvider`, module F18), and its get/update operations (§9.9).

type Row = schema.ChannelOrderSettingsRow;
type Insert = typeof schema.channelOrderSettings.$inferInsert;
type UpdateInput = Parameters<OperationHandler<typeof channelOrderSettingsUpdate>>[0];

/** The environment's default content locale (F05), for records no shopper gave a language. */
export async function defaultLocale(): Promise<string | undefined> {
  const [row] = await db
    .select({ locale: schema.environmentLocale.locale })
    .from(schema.environmentLocale)
    .where(eq(schema.environmentLocale.is_default, true));
  return row?.locale;
}

export const ORDER_SETTINGS_FIELDS = [
  'auto_confirm_orders',
  'auto_confirm_requires_payment',
  'hold_risk_level',
  'auto_fulfill_digital',
  'auto_fulfill_gift_cards',
  'auto_fulfill_services',
  'fulfillment_requires_approval',
  'use_pending_fulfillment_step',
  'allow_unpaid_fulfillment',
  'mark_shipped_on_label_purchase',
  'capture_on_fulfillment',
  'allow_mark_as_paid',
  'allow_unpaid_orders',
  'unpaid_order_expiry_minutes',
  'unpaid_reminder_offsets_minutes',
  'delete_expired_orders_after_days',
  'draft_order_expiry_days',
  'draft_line_price_freeze_hours',
  'include_draft_order_in_voucher_usage',
  'edit_window_minutes',
  'allow_edit_after_payment',
  'edit_additional_payment_mode',
  'edit_refund_mode',
  'customer_cancel_window_minutes',
  'allow_customer_returns',
  'return_window_days',
  'return_window_anchor',
  'return_requires_approval',
  'require_refund_reason',
  'allowed_return_resolutions',
  'return_shipping_paid_by',
  'return_shipping_fee_amount',
  'restocking_fee_percent',
  'return_label_mode',
  'return_ship_by_days',
  'store_credit_bonus_percent',
  'invoice_provider',
  'auto_issue_invoice_on',
  'auto_send_invoice',
  'credit_note_on_refund',
  'proforma_for_unpaid',
] as const;
type Field = (typeof ORDER_SETTINGS_FIELDS)[number];

/** numeric columns compared by value, not text (`10` = `10.0000`). */
const NUMERIC_FIELDS = new Set<Field>([
  'return_shipping_fee_amount',
  'restocking_fee_percent',
  'store_credit_bonus_percent',
]);

const percent = (value: string) => Number(value).toFixed(4);
const appId = (id: string) => encodePublicId('app', id);
const conId = (id: string) => encodePublicId('con', id);

/** F18.13: the invoice app (`app_…`) and F24 connection (`con_…`) as column values. */
function providerColumns(input: Partial<UpdateInput>): Partial<Insert> {
  const out: Partial<Insert> = {};
  for (const [field, prefix] of [
    ['invoice_app_id', 'app'],
    ['invoice_integration_connection_id', 'con'],
  ] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (value === null) {
      out[field] = null;
      continue;
    }
    const raw = decodePublicId(prefix, value);
    if (raw === undefined) throw invalid(field, 'invalid_reference');
    out[field] = raw;
  }
  return out;
}

export function presentOrderSettings(row: Row): ChannelOrderSettings {
  const out: Record<string, unknown> = { channel_id: chnId(row.channel_id) };
  for (const field of ORDER_SETTINGS_FIELDS) out[field] = row[field];
  out['restocking_fee_percent'] = percent(row.restocking_fee_percent);
  out['store_credit_bonus_percent'] = percent(row.store_credit_bonus_percent);
  out['invoice_app_id'] = row.invoice_app_id === null ? null : appId(row.invoice_app_id);
  out['invoice_integration_connection_id'] =
    row.invoice_integration_connection_id === null
      ? null
      : conId(row.invoice_integration_connection_id);
  out['version'] = row.version;
  out['updated_at'] = iso(row.updated_at);
  return out as ChannelOrderSettings;
}

async function selectSettings(channelId: string, lock = false): Promise<Row | undefined> {
  const query = db
    .select()
    .from(schema.channelOrderSettings)
    .where(eq(schema.channelOrderSettings.channel_id, channelId))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

async function insertSettings(channelId: string, values: Partial<Insert> = {}): Promise<Row> {
  const [row] = await db
    .insert(schema.channelOrderSettings)
    .values({ ...values, channel_id: channelId, updated_by_type: 'system' })
    .onConflictDoNothing()
    .returning();
  return row ?? ((await selectSettings(channelId)) as Row);
}

/**
 * The order settings of a channel. A channel made before F18 (or seeded without its providers)
 * has no row yet; it is created with the §5.14 defaults on first read.
 */
export async function loadOrderSettings(channelId: string, lock = false): Promise<Row> {
  const row = await selectSettings(channelId, lock);
  if (row) return row;
  await insertSettings(channelId);
  return (await selectSettings(channelId, lock)) as Row;
}

/** Cross-field rules of §5.14 the column checks cannot express. */
function checkSettings(candidate: Row): void {
  const expiry = candidate.unpaid_order_expiry_minutes;
  const offsets = candidate.unpaid_reminder_offsets_minutes;
  if (expiry !== null) {
    const late = offsets.findIndex((offset) => offset >= expiry);
    if (late >= 0) {
      throw invalid(`unpaid_reminder_offsets_minutes[${String(late)}]`, 'reminder_after_expiry');
    }
  }
  if (candidate.allowed_return_resolutions.length === 0 && candidate.allow_customer_returns) {
    throw invalid('allowed_return_resolutions', 'at_least_one');
  }
  if (candidate.invoice_provider === 'app' && candidate.invoice_app_id === null) {
    throw invalid('invoice_app_id', 'required');
  }
  if (
    candidate.invoice_provider === 'integration' &&
    candidate.invoice_integration_connection_id === null
  ) {
    throw invalid('invoice_integration_connection_id', 'required');
  }
}

function settingsColumns(input: Partial<UpdateInput>): Partial<Insert> {
  const out: Record<string, unknown> = {};
  for (const field of ORDER_SETTINGS_FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (value === undefined) continue;
    if (field === 'unpaid_reminder_offsets_minutes') {
      out[field] = [...new Set(value as number[])].sort((a, b) => b - a);
    } else if (field === 'allowed_return_resolutions') {
      out[field] = [...new Set(value as string[])];
    } else {
      out[field] = value;
    }
  }
  return out;
}

function sameValue(field: string, before: unknown, after: unknown): boolean {
  if (NUMERIC_FIELDS.has(field as Field)) {
    return (before === null ? null : Number(before)) === (after === null ? null : Number(after));
  }
  return JSON.stringify(before ?? null) === JSON.stringify(after ?? null);
}

/** `ChannelSettingsProvider` of F18 (S-05): `channel_order_settings`, one row per channel. */
export class ChannelOrderSettingsProvider implements ChannelSettingsProvider {
  readonly table = 'channel_order_settings';
  readonly module = 'F18';
  readonly isOneToOne = true;

  defaultsFor(): SettingsValues {
    return { auto_confirm_orders: true, allow_mark_as_paid: true };
  }

  async create(channel: ChannelRow, values: SettingsValues): Promise<void> {
    const known = new Set<string>(ORDER_SETTINGS_FIELDS);
    const unknown = Object.keys(values).find((key) => !known.has(key));
    if (unknown !== undefined) throw invalid(unknown, 'unknown_field');
    const columns = settingsColumns(values);
    const defaults = await insertSettings(channel.id, {});
    const candidate = { ...defaults, ...columns } as Row;
    checkSettings(candidate);
    if (Object.keys(columns).length > 0) {
      await db
        .update(schema.channelOrderSettings)
        .set(columns)
        .where(eq(schema.channelOrderSettings.channel_id, channel.id));
    }
  }

  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    const row = await selectSettings(source.id);
    if (!row) return;
    const copied: Record<string, unknown> = {};
    for (const field of ORDER_SETTINGS_FIELDS) copied[field] = row[field];
    // Environment-bound references are not copied blindly: the warehouse stays, apps do not.
    copied['default_return_warehouse_id'] = row.default_return_warehouse_id;
    copied['non_returnable_rules'] = row.non_returnable_rules;
    await insertSettings(target.id, {
      ...(copied as Partial<Insert>),
      environment_id: target.environment_id,
    });
  }

  async deleteBlockers(channel: ChannelRow): Promise<DeleteBlocker[]> {
    const [row] = (
      await db.execute<{ n: number }>(
        sql`select count(*)::int as n from sales_order where channel_id = ${channel.id}`,
      )
    ).rows;
    const count = row?.n ?? 0;
    return count === 0 ? [] : [{ code: 'HAS_ORDERS', count, message: 'orders' }];
  }

  /** Moves a batch of orders; each gets a `channel_migrated` timeline entry (§8.4). */
  async migrate(from: ChannelRow, to: ChannelRow, batch: number): Promise<number> {
    const moved = await db.execute<{ id: string; environment_id: string }>(sql`
      update sales_order set channel_id = ${to.id}
      where id in (select id from sales_order where channel_id = ${from.id} limit ${batch})
      returning id, environment_id`);
    if (moved.rows.length === 0) return 0;
    await db.insert(schema.orderEvent).values(
      moved.rows.map((row) => ({
        environment_id: row.environment_id,
        order_id: row.id,
        type: 'channel_migrated' as const,
        actor_type: 'system' as const,
        data: { from: encodePublicId('chn', from.id), to: encodePublicId('chn', to.id) },
      })),
    );
    return moved.rows.length;
  }

  async delete(channel: ChannelRow): Promise<void> {
    await db.execute(sql`delete from channel_order_settings where channel_id = ${channel.id}`);
  }

  async reference(channelId: string): Promise<string | null> {
    const row = await selectSettings(channelId);
    return row ? chnId(row.channel_id) : null;
  }
}

export function settingsHandlers(deps: OrderDependencies) {
  return {
    get: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      return presentOrderSettings(await loadOrderSettings(channel.id));
    }) satisfies OperationHandler<typeof channelOrderSettingsGet>,

    update: (async (input: UpdateInput, context: OperationContext) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      const current = await loadOrderSettings(channel.id, true);
      assertExpectedVersion(current.version, input.expected_version);
      const changes = { ...settingsColumns(input), ...providerColumns(input) };
      const candidate = { ...current, ...changes } as Row;
      checkSettings(candidate);
      const diff: Record<string, [unknown, unknown]> = {};
      for (const field of [
        ...ORDER_SETTINGS_FIELDS,
        'invoice_app_id',
        'invoice_integration_connection_id',
      ] as const) {
        if (!sameValue(field, current[field], candidate[field])) {
          diff[field] = [current[field] ?? null, candidate[field] ?? null];
        }
      }
      if (Object.keys(diff).length === 0) return presentOrderSettings(current);
      const [updated] = await db
        .update(schema.channelOrderSettings)
        .set({
          ...changes,
          version: sql`${schema.channelOrderSettings.version} + 1`,
          updated_at: new Date(),
          ...actorColumns(context),
        })
        .where(eq(schema.channelOrderSettings.channel_id, channel.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'channel_order_settings.update',
        action: 'update',
        resource: { type: 'channel_order_settings', id: channel.id, display: channel.name },
        before: current,
        after: updated,
      });
      const view = presentOrderSettings(updated);
      await emitOrder(context, 'channel.order_settings_updated', channel.id, view, {
        channelId: channel.id,
        changes: diff,
      });
      return view;
    }) satisfies OperationHandler<typeof channelOrderSettingsUpdate>,
  };
}
