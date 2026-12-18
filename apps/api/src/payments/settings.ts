import {
  ApiError,
  assertExpectedVersion,
  ChannelPaymentSettingsFields,
  type ChannelPaymentSettings,
  type channelPaymentSettingsGet,
  type channelPaymentSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { z } from 'zod';
import { environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type {
  ChannelSettingsProvider,
  DeleteBlocker,
  SettingsValues,
} from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { FraudConnections, PaymentsDependencies } from './ports.js';
import { actorColumns, chnId, emitPayment, findChannel, conId, iso, uuidOf } from './support.js';

// F16 §5.4 channel payment settings (slice F16.1): the 1:1 row F05 creates with every channel
// (`ChannelSettingsProvider`, module F16), and its get/update operations.

type Row = schema.ChannelPaymentSettingsRow;
type Insert = typeof schema.channelPaymentSettings.$inferInsert;
type UpdateInput = Parameters<OperationHandler<typeof channelPaymentSettingsUpdate>>[0];

export const SETTINGS_FIELDS = [
  'default_flow',
  'capture_trigger',
  'capture_delay_minutes',
  'partial_capture_on_partial_fulfillment',
  'capture_shipping_with',
  'authorization_expiry_warning_hours',
  'auto_capture_before_expiry',
  'release_funds_for_unfinished_checkouts',
  'checkout_ttl_before_releasing_funds_hours',
  'release_funds_cutoff_at',
  'void_on_order_cancel',
  'refund_on_order_cancel',
  'auto_refund_overcharge',
  'allow_mark_as_paid',
  'require_proof_for_mark_as_paid',
  'max_payment_attempts_per_checkout',
  'fraud_check',
  'fraud_connection_id',
  'risk_hold_threshold',
  'risk_block_threshold',
  'dispute_alert_days',
  'allow_test_gateways_in_production',
] as const;

const OverridesSchema = z.object(ChannelPaymentSettingsFields).strict();

export function presentSettings(row: Row): ChannelPaymentSettings {
  return {
    channel_id: chnId(row.channel_id),
    default_flow: row.default_flow,
    capture_trigger: row.capture_trigger,
    capture_delay_minutes: row.capture_delay_minutes,
    partial_capture_on_partial_fulfillment: row.partial_capture_on_partial_fulfillment,
    capture_shipping_with: row.capture_shipping_with,
    authorization_expiry_warning_hours: row.authorization_expiry_warning_hours,
    auto_capture_before_expiry: row.auto_capture_before_expiry,
    release_funds_for_unfinished_checkouts: row.release_funds_for_unfinished_checkouts,
    checkout_ttl_before_releasing_funds_hours: row.checkout_ttl_before_releasing_funds_hours,
    release_funds_cutoff_at: iso(row.release_funds_cutoff_at),
    void_on_order_cancel: row.void_on_order_cancel,
    refund_on_order_cancel: row.refund_on_order_cancel,
    auto_refund_overcharge: row.auto_refund_overcharge,
    allow_mark_as_paid: row.allow_mark_as_paid,
    require_proof_for_mark_as_paid: row.require_proof_for_mark_as_paid,
    max_payment_attempts_per_checkout: row.max_payment_attempts_per_checkout,
    fraud_check: row.fraud_check,
    fraud_connection_id: row.fraud_connection_id ? conId(row.fraud_connection_id) : null,
    risk_hold_threshold: row.risk_hold_threshold,
    risk_block_threshold: row.risk_block_threshold,
    dispute_alert_days: row.dispute_alert_days,
    allow_test_gateways_in_production: row.allow_test_gateways_in_production,
    version: row.version,
    updated_at: iso(row.updated_at) as string,
  };
}

async function selectSettings(channelId: string, lock = false): Promise<Row | undefined> {
  const query = db
    .select()
    .from(schema.channelPaymentSettings)
    .where(eq(schema.channelPaymentSettings.channel_id, channelId))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

/** Inserts the defaults of §5.4 (plus overrides) unless the channel already has its row. */
async function insertSettings(channelId: string, values: Partial<Insert> = {}): Promise<Row> {
  const [row] = await db
    .insert(schema.channelPaymentSettings)
    .values({ ...values, channel_id: channelId, updated_by_type: 'system' })
    .onConflictDoNothing()
    .returning();
  return row ?? ((await selectSettings(channelId)) as Row);
}

/**
 * The settings of a channel. Channels made before F16 have no row yet; it is created with the
 * defaults on first read.
 */
export async function loadChannelSettings(channelId: string, lock = false): Promise<Row> {
  const row = await selectSettings(channelId, lock);
  if (row) return row;
  await insertSettings(channelId);
  return (await selectSettings(channelId, lock)) as Row;
}

/** Checks the whole candidate settings row (§5.4, BR-F16-01, fraud hook §8.13). */
async function checkSettings(
  candidate: Pick<
    Row,
    | 'fraud_check'
    | 'fraud_connection_id'
    | 'risk_hold_threshold'
    | 'risk_block_threshold'
    | 'allow_test_gateways_in_production'
  >,
  fraud: FraudConnections,
  environmentKind: string | null,
): Promise<void> {
  if (
    candidate.risk_hold_threshold !== null &&
    candidate.risk_block_threshold !== null &&
    Number(candidate.risk_block_threshold) <= Number(candidate.risk_hold_threshold)
  ) {
    throw invalid('risk_block_threshold', 'must_exceed_hold_threshold');
  }
  for (const field of ['risk_hold_threshold', 'risk_block_threshold'] as const) {
    const value = candidate[field];
    if (value !== null && Number(value) > 100) throw invalid(field, 'out_of_range');
  }
  if (candidate.fraud_check !== 'off') {
    if (candidate.fraud_connection_id === null) {
      throw new ApiError({ code: 'DEPENDENCY', field: 'fraud_connection_id' });
    }
    if (!(await fraud.isUsable(candidate.fraud_connection_id))) {
      throw new ApiError({ code: 'DEPENDENCY', field: 'fraud_connection_id' });
    }
  }
  if (
    candidate.allow_test_gateways_in_production &&
    environmentKind !== null &&
    environmentKind !== 'production'
  ) {
    throw invalid('allow_test_gateways_in_production', 'production_environment_only');
  }
}

/** Input fields (public ids, ISO dates) as columns. */
function settingsColumns(input: Partial<UpdateInput>): Partial<Insert> {
  const out: Partial<Insert> = {};
  for (const field of SETTINGS_FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (value === undefined) continue;
    if (field === 'fraud_connection_id') {
      if (value === null) out.fraud_connection_id = null;
      else {
        const id = uuidOf('con', value as string);
        if (id === undefined) throw invalid('fraud_connection_id', 'invalid_id');
        out.fraud_connection_id = id;
      }
    } else if (field === 'release_funds_cutoff_at') {
      out.release_funds_cutoff_at = value === null ? null : new Date(value as string);
    } else if (field === 'dispute_alert_days') {
      out.dispute_alert_days = [...new Set(value as number[])].sort((a, b) => b - a);
    } else {
      (out as Record<string, unknown>)[field] = value;
    }
  }
  return out;
}

const normalize = (field: string, value: unknown) =>
  field === 'release_funds_cutoff_at' ? iso(value as Date | string | null) : value;

/** F05 §8.3 provider of the 1:1 `channel_payment_settings` row (F16 §5.4). */
export class ChannelPaymentSettingsProvider implements ChannelSettingsProvider {
  readonly table = 'channel_payment_settings';
  readonly module = 'F16';
  readonly isOneToOne = true;

  constructor(private readonly deps: Pick<PaymentsDependencies, 'fraud'>) {}

  defaultsFor(): SettingsValues {
    return { default_flow: 'charge', capture_trigger: 'on_order_created' };
  }

  async create(channel: ChannelRow, values: SettingsValues): Promise<void> {
    const parsed = OverridesSchema.safeParse(values);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const keys = issue?.code === 'unrecognized_keys' ? issue.keys : [];
      const path = [...(issue?.path ?? []), ...keys.slice(0, 1)].join('.');
      throw invalid(path === '' ? 'settings' : path, 'invalid_value');
    }
    const columns = settingsColumns(parsed.data);
    await checkSettings(
      {
        fraud_check: columns.fraud_check ?? 'off',
        fraud_connection_id: columns.fraud_connection_id ?? null,
        risk_hold_threshold: columns.risk_hold_threshold ?? null,
        risk_block_threshold: columns.risk_block_threshold ?? null,
        allow_test_gateways_in_production: columns.allow_test_gateways_in_production ?? false,
      },
      this.deps.fraud,
      null,
    );
    await insertSettings(channel.id, columns);
  }

  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    const row = await selectSettings(source.id);
    if (!row) return;
    // A fraud connection is per environment; without it the copy has no fraud check (§8.13).
    const fraudUsable =
      row.fraud_connection_id !== null && (await this.deps.fraud.isUsable(row.fraud_connection_id));
    /* eslint-disable @typescript-eslint/no-unused-vars -- not copied */
    const {
      channel_id: _c,
      environment_id: _e,
      version: _v,
      updated_at: _u,
      updated_by_type: _t,
      updated_by_id: _i,
      ...rest
    } = row;
    /* eslint-enable @typescript-eslint/no-unused-vars -- end of the copied columns */
    await insertSettings(target.id, {
      ...rest,
      environment_id: target.environment_id,
      fraud_check: fraudUsable ? row.fraud_check : 'off',
      fraud_connection_id: fraudUsable ? row.fraud_connection_id : null,
    });
  }

  async deleteBlockers(channel: ChannelRow): Promise<DeleteBlocker[]> {
    const [row] = (
      await db.execute<{ n: number }>(
        sql`select count(*)::int as n from payment_transaction where channel_id = ${channel.id}`,
      )
    ).rows;
    const count = row?.n ?? 0;
    return count === 0 ? [] : [{ code: 'HAS_TRANSACTIONS', count, message: 'transactions' }];
  }

  async migrate(from: ChannelRow, to: ChannelRow, batch: number): Promise<number> {
    const moved = await db.execute<{ id: string }>(sql`
      update payment_transaction set channel_id = ${to.id}
      where id in (select id from payment_transaction where channel_id = ${from.id} limit ${batch})
      returning id`);
    return moved.rows.length;
  }

  async delete(channel: ChannelRow): Promise<void> {
    await db.execute(sql`delete from channel_payment_settings where channel_id = ${channel.id}`);
  }

  async reference(channelId: string): Promise<string | null> {
    const row = await selectSettings(channelId);
    return row ? chnId(row.channel_id) : null;
  }
}

export function settingsHandlers(deps: PaymentsDependencies) {
  return {
    get: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      return presentSettings(await loadChannelSettings(channel.id));
    }) satisfies OperationHandler<typeof channelPaymentSettingsGet>,

    update: (async (input: UpdateInput, context: OperationContext) => {
      const environment = environmentOf(context);
      const channel = await findChannel(input.channel_id);
      const current = await loadChannelSettings(channel.id, true);
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const changes = settingsColumns(input);
      const candidate = { ...current, ...changes } as Row;
      await checkSettings(candidate, deps.fraud, environment.kind);
      const diff: Record<string, [unknown, unknown]> = {};
      for (const field of SETTINGS_FIELDS) {
        const before = normalize(field, current[field]);
        const after = normalize(field, candidate[field]);
        const same =
          field === 'risk_hold_threshold' || field === 'risk_block_threshold'
            ? (before === null ? null : Number(before)) === (after === null ? null : Number(after))
            : JSON.stringify(before ?? null) === JSON.stringify(after ?? null);
        if (!same) diff[field] = [before ?? null, after ?? null];
      }
      if (Object.keys(diff).length === 0) return presentSettings(current);
      const [updated] = await db
        .update(schema.channelPaymentSettings)
        .set({
          ...changes,
          version: sql`${schema.channelPaymentSettings.version} + 1`,
          updated_at: new Date(),
          ...actorColumns(context),
        })
        .where(eq(schema.channelPaymentSettings.channel_id, channel.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'channel_payment_settings.update',
        action: 'update',
        resource: { type: 'channel_payment_settings', id: channel.id, display: channel.name },
        before: current,
        after: updated,
      });
      await emitPayment(
        context,
        'channel_payment_settings.updated',
        channel.id,
        { channel_id: chnId(channel.id), changes: Object.keys(diff) },
        { channelId: channel.id, changes: diff },
      );
      return presentSettings(updated);
    }) satisfies OperationHandler<typeof channelPaymentSettingsUpdate>,
  };
}
