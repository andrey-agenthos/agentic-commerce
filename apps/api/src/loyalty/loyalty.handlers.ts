import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  loyaltyError,
  resolveList,
  type LoyaltyLedgerEntry,
  type LoyaltyLot,
  type LoyaltyMember,
  type LoyaltyProgram,
  type LoyaltyProgramChannel,
  type LoyaltySummary,
  type storefrontLoyaltyEnroll,
  type storefrontLoyaltyLedger,
  type storefrontLoyaltyMe,
  type storefrontLoyaltyClaimSocial,
  type storefrontLoyaltyOptOut,
  type storefrontLoyaltyProgram,
  type loyaltyMemberEnroll,
  type loyaltyMemberSetTier,
  type loyaltyLedgerList,
  type loyaltyLotList,
  type loyaltyMemberGet,
  type loyaltyMemberRecalculate,
  type loyaltyPointsAdjust,
  type loyaltyPointsAdjustBulk,
  type loyaltyMemberList,
  type loyaltyMemberOptOut,
  type loyaltyMemberReactivate,
  type loyaltyMemberSuspend,
  type loyaltyProgramActivate,
  type loyaltyProgramArchive,
  type loyaltyProgramChannelDelete,
  type loyaltyProgramChannelUpsert,
  type loyaltyProgramCreate,
  type loyaltyProgramGet,
  type loyaltyProgramPause,
  type loyaltyProgramResume,
  type loyaltyProgramUpdate,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { createSystemRule, ler } from './earn-rules.js';
import { claimedRules, claimSocial, earnPreview } from './engagement.js';
import { freeProducts, liveRewards, rewardsAvailable, storefrontReward } from './rewards.js';
import type { LoyaltyCustomer, LoyaltyDependencies } from './ports.js';
import { localeOf, localized, localizedOne } from './texts.js';
import {
  activeTiers,
  evaluateUpgrade,
  storefrontTier,
  tierHandlers,
  tierSummary,
} from './tiers.js';
import {
  creditPoints,
  debitPoints,
  expireAll,
  lle,
  llt,
  refreshMemberCaches,
  type Movement,
} from './points.js';

// F20 §9.2–§9.3 program and member core (slice F20.1). The loyalty_* tables are F20's; customers
// (F14) and channels (F05) are read through the ports in ./ports.ts.

type ProgramRow = schema.LoyaltyProgramRow;
type ChannelRow = schema.LoyaltyProgramChannelRow;
type MemberRow = schema.LoyaltyMemberRow;

const MEMBER_SORT: SortColumns = {
  id: sql`m.id`,
  created_at: sql`m.created_at`,
  enrolled_at: sql`m.enrolled_at`,
  balance_available: sql`m.balance_available`,
  lifetime_points_earned: sql`m.lifetime_points_earned`,
  last_activity_at: sql`m.last_activity_at`,
};
/** At most this many customers match a members search (§12.3); a narrower text finds the rest. */
const MEMBER_SEARCH_LIMIT = 1000;
const dayEnd = (day: string) => sql`(${day}::date + 1)::timestamptz`;
const DAY_MS = 86_400_000;
const BACKFILL_PAGE = 500;
const MEMBER_STATUSES = ['active', 'suspended', 'opted_out', 'closed'] as const;

const iso = (value: Date | null) => (value ? value.toISOString() : null);
const lpg = (id: string) => encodePublicId('lpg', id);
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const chn = (id: string) => encodePublicId('chn', id);

const actor = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type as ProgramRow['updated_by_type'],
  updated_by_id: context.principal.actor.id,
});

/** §5.2 note: the return rate is earn rate × point value, in percent. */
function returnRate(row: ChannelRow): string {
  return (Number(row.earn_points_per_unit) * Number(row.point_value_amount) * 100).toFixed(2);
}

function presentChannel(row: ChannelRow): LoyaltyProgramChannel {
  return {
    channel_id: chn(row.channel_id),
    currency: row.currency,
    is_enabled: row.is_enabled,
    is_redemption_enabled: row.is_redemption_enabled,
    earn_points_per_unit: row.earn_points_per_unit,
    point_value_amount: row.point_value_amount,
    min_redeem_points: row.min_redeem_points,
    redeem_step_points: row.redeem_step_points,
    max_redeem_percent_of_order: row.max_redeem_percent_of_order,
    min_order_amount_for_redeem: row.min_order_amount_for_redeem,
    return_rate_percent: returnRate(row),
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}

async function channelsOf(programId: string): Promise<ChannelRow[]> {
  return db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(eq(schema.loyaltyProgramChannel.program_id, programId))
    .orderBy(schema.loyaltyProgramChannel.created_at);
}

async function memberCounts(programId: string): Promise<LoyaltyProgram['member_counts']> {
  const rows = await db
    .select({ status: schema.loyaltyMember.status, count: sql<number>`count(*)::int` })
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.program_id, programId))
    .groupBy(schema.loyaltyMember.status);
  const counts = Object.fromEntries(MEMBER_STATUSES.map((s) => [s, 0])) as Record<
    (typeof MEMBER_STATUSES)[number],
    number
  >;
  for (const row of rows) counts[row.status] = row.count;
  return counts;
}

async function presentProgram(row: ProgramRow): Promise<LoyaltyProgram> {
  const [channels, counts] = await Promise.all([channelsOf(row.id), memberCounts(row.id)]);
  return {
    id: lpg(row.id),
    status: row.status,
    name: row.name,
    points_name: row.points_name,
    points_name_singular: row.points_name_singular,
    enrollment_mode: row.enrollment_mode,
    require_marketing_consent_to_enroll: row.require_marketing_consent_to_enroll,
    allow_guest_earning_claim: row.allow_guest_earning_claim,
    guest_claim_lookback_days: row.guest_claim_lookback_days,
    earn_basis_tax_mode: row.earn_basis_tax_mode,
    earn_include_shipping: row.earn_include_shipping,
    earn_exclude_gift_card_tender: row.earn_exclude_gift_card_tender,
    earn_exclude_store_credit_tender: row.earn_exclude_store_credit_tender,
    earn_excluded_product_kinds: row.earn_excluded_product_kinds,
    earn_trigger: row.earn_trigger,
    rounding_mode: row.rounding_mode,
    pending_mode: row.pending_mode,
    pending_days: row.pending_days,
    delivery_fallback_days: row.delivery_fallback_days,
    expiry_policy: row.expiry_policy,
    expiry_months: row.expiry_months,
    inactivity_months: row.inactivity_months,
    inactivity_activity_types:
      row.inactivity_activity_types as LoyaltyProgram['inactivity_activity_types'],
    expiry_warning_days: row.expiry_warning_days,
    negative_balance_policy: row.negative_balance_policy,
    max_points_per_order: row.max_points_per_order,
    max_balance: row.max_balance,
    restore_points_on_order_cancel: row.restore_points_on_order_cancel,
    restore_points_on_refund: row.restore_points_on_refund,
    restored_expired_grace_days: row.restored_expired_grace_days,
    tier_metric: row.tier_metric,
    tier_period: row.tier_period,
    tier_count_adjustments: row.tier_count_adjustments,
    tier_spend_currency: row.tier_spend_currency,
    tier_retention_months: row.tier_retention_months,
    tier_grace_days: row.tier_grace_days,
    tier_downgrade_mode: row.tier_downgrade_mode,
    liability_currency: row.liability_currency,
    liability_point_value_amount: row.liability_point_value_amount,
    expected_breakage_percent: row.expected_breakage_percent,
    terms_url: row.terms_url,
    description: row.description ?? null,
    launched_at: iso(row.launched_at),
    paused_at: iso(row.paused_at),
    channels: channels.map(presentChannel),
    member_counts: counts,
    metadata: row.metadata,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function presentMember(row: MemberRow, customer: LoyaltyCustomer | null): LoyaltyMember {
  return {
    id: lmb(row.id),
    customer_id: cus(row.customer_id),
    customer: customer
      ? { email: customer.email, first_name: customer.first_name, last_name: customer.last_name }
      : null,
    status: row.status,
    enrolled_at: row.enrolled_at.toISOString(),
    enrollment_source: row.enrollment_source,
    suspended_reason: row.suspended_reason,
    opted_out_at: iso(row.opted_out_at),
    closed_at: iso(row.closed_at),
    balance_available: row.balance_available,
    balance_pending: row.balance_pending,
    balance_held: row.balance_held,
    points_debt: row.points_debt,
    lifetime_points_earned: row.lifetime_points_earned,
    lifetime_points_redeemed: row.lifetime_points_redeemed,
    lifetime_points_expired: row.lifetime_points_expired,
    tier_id: row.tier_id ? encodePublicId('ltr', row.tier_id) : null,
    tier_achieved_at: iso(row.tier_achieved_at),
    tier_valid_until: row.tier_valid_until,
    tier_grace_until: row.tier_grace_until,
    tier_locked_until: row.tier_locked_until,
    tier_qualifying_value: String(Number(row.tier_qualifying_value)),
    next_expiry_on: row.next_expiry_on,
    next_expiry_points: row.next_expiry_points,
    last_activity_at: iso(row.last_activity_at),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function findProgram(environmentId: string): Promise<ProgramRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.loyaltyProgram)
    .where(eq(schema.loyaltyProgram.environment_id, environmentId))
    .limit(1);
  return row;
}

async function requireProgram(environmentId: string, lock = false): Promise<ProgramRow> {
  const query = db
    .select()
    .from(schema.loyaltyProgram)
    .where(eq(schema.loyaltyProgram.environment_id, environmentId))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw notFound();
  return row;
}

const stateError = (from: string, to: string) =>
  new ApiError({ code: 'STATE_TRANSITION', details: { from, to } });

function programEventData(row: ProgramRow, reason: string | null = null) {
  return { program_id: lpg(row.id), status: row.status, name: row.name, reason };
}

function memberEventData(row: MemberRow, reason: string | null = null) {
  return {
    member_id: lmb(row.id),
    customer_id: cus(row.customer_id),
    status: row.status,
    enrollment_source: row.enrollment_source,
    reason,
  };
}

/** The setting columns of `loyalty_program.create` / `.update` input, as row values. */
function settingValues(input: Record<string, unknown>): Partial<ProgramRow> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || key === 'expected_version' || key === 'channels') continue;
    out[key] = value;
  }
  return out;
}

/** Cross-field rules the columns alone do not catch (§5.1). */
function assertSettings(row: Partial<ProgramRow>): void {
  if (row.expiry_policy === 'fixed_lot' && (row.expiry_months ?? null) === null) {
    throw invalid('expiry_months', 'required_for_fixed_lot');
  }
  if (row.expiry_policy === 'inactivity' && (row.inactivity_months ?? null) === null) {
    throw invalid('inactivity_months', 'required_for_inactivity');
  }
  if (row.tier_metric === 'spend' && (row.tier_spend_currency ?? null) === null) {
    throw invalid('tier_spend_currency', 'required_for_spend_metric');
  }
}

type ChannelInput = {
  channel_id: string;
  earn_points_per_unit?: string | undefined;
  point_value_amount: string;
  min_redeem_points?: number | undefined;
  redeem_step_points?: number | undefined;
  max_redeem_percent_of_order?: string | undefined;
  min_order_amount_for_redeem?: string | null | undefined;
  is_enabled?: boolean | undefined;
  is_redemption_enabled?: boolean | undefined;
};

function channelValues(input: ChannelInput) {
  const out: Partial<ChannelRow> = { point_value_amount: input.point_value_amount };
  if (input.earn_points_per_unit !== undefined) {
    out.earn_points_per_unit = input.earn_points_per_unit;
  }
  if (input.min_redeem_points !== undefined) out.min_redeem_points = input.min_redeem_points;
  if (input.redeem_step_points !== undefined) out.redeem_step_points = input.redeem_step_points;
  if (input.max_redeem_percent_of_order !== undefined) {
    if (Number(input.max_redeem_percent_of_order) > 100) {
      throw invalid('max_redeem_percent_of_order', 'out_of_range');
    }
    out.max_redeem_percent_of_order = input.max_redeem_percent_of_order;
  }
  if (input.min_order_amount_for_redeem !== undefined) {
    out.min_order_amount_for_redeem = input.min_order_amount_for_redeem;
  }
  if (input.is_enabled !== undefined) out.is_enabled = input.is_enabled;
  if (input.is_redemption_enabled !== undefined) {
    out.is_redemption_enabled = input.is_redemption_enabled;
  }
  return out;
}

const LEDGER_SORT: SortColumns = { id: sql`l.id`, occurred_at: sql`l.occurred_at` };

function presentEntry(row: schema.LoyaltyPointsLedgerRow): LoyaltyLedgerEntry {
  return {
    id: lle(row.id),
    member_id: lmb(row.member_id),
    customer_id: cus(row.customer_id),
    entry_type: row.entry_type,
    points: row.points,
    credit_status: row.credit_status,
    lot_id: row.lot_id ? llt(row.lot_id) : null,
    lot_allocations: row.lot_allocations
      ? row.lot_allocations.map((entry) => ({ lot_id: llt(entry.lot_id), points: entry.points }))
      : null,
    unallocated_points: row.unallocated_points,
    debt_repaid_points: row.debt_repaid_points,
    source_type: row.source_type,
    source_id: row.source_id,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    related_entry_id: row.related_entry_id ? lle(row.related_entry_id) : null,
    reason_code: row.reason_code,
    note: row.note,
    is_note_public: row.is_note_public,
    breakdown: row.breakdown,
    balance_after_available: row.balance_after_available,
    balance_after_pending: row.balance_after_pending,
    actor: { type: row.actor_type, id: row.actor_id },
    occurred_at: row.occurred_at.toISOString(),
  };
}

function presentLot(row: schema.LoyaltyPointsLotRow): LoyaltyLot {
  return {
    id: llt(row.id),
    member_id: lmb(row.member_id),
    ledger_entry_id: lle(row.ledger_entry_id),
    source_type: row.source_type,
    points_original: row.points_original,
    points_remaining: row.points_remaining,
    points_reversed: row.points_reversed,
    points_expired: row.points_expired,
    status: row.status,
    earned_at: row.earned_at.toISOString(),
    available_at: iso(row.available_at),
    expires_at: iso(row.expires_at),
    closed_at: iso(row.closed_at),
  };
}

export function loyaltyHandlers(deps: LoyaltyDependencies, registered: OperationHandlers) {
  const tiers = tierHandlers(deps, registered);
  async function resolveChannel(environmentId: string, ref: string, field: string) {
    const id = await deps.channels.resolve(environmentId, ref);
    if (!id) throw notFound(field);
    const currencies = await deps.channels.currencies(environmentId, [id]);
    return { id, currency: currencies.get(id) ?? '' };
  }

  async function bumpProgram(row: ProgramRow, context: OperationContext): Promise<ProgramRow> {
    const [updated] = await db
      .update(schema.loyaltyProgram)
      .set({ version: row.version + 1, ...actor(context) })
      .where(eq(schema.loyaltyProgram.id, row.id))
      .returning();
    return updated ?? row;
  }

  async function enrollOne(
    program: ProgramRow,
    customerId: string,
    source: MemberRow['enrollment_source'],
    context: OperationContext,
  ): Promise<{ row: MemberRow; created: boolean }> {
    const [existing] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.customer_id, customerId),
        ),
      )
      .for('update')
      .limit(1);
    if (existing) {
      if (existing.status === 'active') return { row: existing, created: false };
      if (existing.status !== 'opted_out') {
        throw loyaltyError('LOYALTY_MEMBER_SUSPENDED', 'customer_id', { status: existing.status });
      }
      // BR-F20-04: re-enrollment brings the same row back, active; its points expired with the
      // opt-out unless the merchant kept them.
      const [row] = await db
        .update(schema.loyaltyMember)
        .set({
          status: 'active',
          enrolled_at: new Date(),
          enrollment_source: source,
          opted_out_at: null,
          balance_held: 0,
          points_debt: 0,
          version: existing.version + 1,
          ...actor(context),
        })
        .where(eq(schema.loyaltyMember.id, existing.id))
        .returning();
      if (!row) throw notFound('customer_id');
      return { row: await placeInTier(program, row, context), created: true };
    }
    const [row] = await db
      .insert(schema.loyaltyMember)
      .values({
        id: newId(),
        environment_id: program.environment_id,
        program_id: program.id,
        customer_id: customerId,
        enrollment_source: source,
        created_by_type: context.principal.actor.type as MemberRow['created_by_type'],
        created_by_id: context.principal.actor.id,
        ...actor(context),
      })
      .returning();
    if (!row) throw notFound('customer_id');
    return { row: await placeInTier(program, row, context), created: true };
  }

  /** §5.5: a member is in a tier whenever the program has tiers (F20.6). */
  async function placeInTier(
    program: ProgramRow,
    row: MemberRow,
    context: OperationContext,
  ): Promise<MemberRow> {
    if (!(await evaluateUpgrade(context, program, row.id, new Date()))) return row;
    const [placed] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(eq(schema.loyaltyMember.id, row.id))
      .limit(1);
    return placed ?? row;
  }

  async function findMember(
    environmentId: string,
    ref: { id?: string | undefined; customer_id?: string | undefined },
    lock = false,
  ): Promise<MemberRow> {
    const program = await findProgram(environmentId);
    if (!program) throw loyaltyError('LOYALTY_NOT_MEMBER', ref.id ? 'id' : 'customer_id');
    const memberId = ref.id ? decodePublicId('lmb', ref.id) : undefined;
    const customerId = ref.customer_id ? decodePublicId('cus', ref.customer_id) : undefined;
    if (ref.id && !memberId) throw notFound('id');
    if (!ref.id && !customerId) throw invalid('customer_id', 'required');
    const query = db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          memberId
            ? eq(schema.loyaltyMember.id, memberId)
            : eq(schema.loyaltyMember.customer_id, customerId ?? ''),
        ),
      )
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) {
      if (memberId) throw notFound('id');
      throw loyaltyError('LOYALTY_NOT_MEMBER', 'customer_id');
    }
    return row;
  }

  async function customerOf(context: OperationContext, row: MemberRow) {
    if (!context.principal.permissions.has('customers:read')) return null;
    const found = await deps.customers.find(environmentOf(context).id, [row.customer_id]);
    return found.get(row.customer_id) ?? null;
  }

  async function emitExpired(
    context: OperationContext,
    movement: Movement & { lotIds: string[] },
    reason: 'opt_out' | 'account_closed' | 'program_archived',
  ): Promise<void> {
    await emit(context, 'loyalty.points_expired', movement.member.id, {
      member_id: lmb(movement.member.id),
      customer_id: cus(movement.member.customer_id),
      points: -movement.entry.points - movement.entry.unallocated_points,
      reason,
      lot_ids: movement.lotIds.map(llt),
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
        held: movement.member.balance_held,
      },
    });
  }

  async function memberTransition(
    context: OperationContext,
    ref: string,
    allowed: readonly MemberRow['status'][],
    to: MemberRow['status'],
    operation: string,
    eventType: string,
    patch: Partial<MemberRow>,
    reason: string | null = null,
  ): Promise<LoyaltyMember> {
    const environment = environmentOf(context);
    const before = await findMember(environment.id, { id: ref }, true);
    if (!allowed.includes(before.status)) throw stateError(before.status, to);
    const [row] = await db
      .update(schema.loyaltyMember)
      .set({ ...patch, status: to, version: before.version + 1, ...actor(context) })
      .where(eq(schema.loyaltyMember.id, before.id))
      .returning();
    if (!row) throw notFound('id');
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'loyalty_member', id: row.id },
      before,
      after: row,
      ...(reason ? { context: { reason } } : {}),
    });
    await emit(context, eventType, row.id, memberEventData(row, reason), {
      status: [before.status, row.status],
    });
    return presentMember(row, await customerOf(context, row));
  }

  async function programTransition(
    context: OperationContext,
    allowed: readonly ProgramRow['status'][],
    to: ProgramRow['status'],
    operation: string,
    eventType: string,
    patch: Partial<ProgramRow>,
    reason: string | null = null,
  ): Promise<ProgramRow> {
    const environment = environmentOf(context);
    const before = await requireProgram(environment.id, true);
    if (!allowed.includes(before.status)) throw stateError(before.status, to);
    const [row] = await db
      .update(schema.loyaltyProgram)
      .set({ ...patch, status: to, version: before.version + 1, ...actor(context) })
      .where(eq(schema.loyaltyProgram.id, before.id))
      .returning();
    if (!row) throw notFound();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'loyalty_program', id: row.id, display: row.name },
      before,
      after: row,
      ...(reason ? { context: { reason } } : {}),
    });
    await emit(context, eventType, row.id, programEventData(row, reason), {
      status: [before.status, row.status],
    });
    return row;
  }

  const pointsAdjust = (async (input, context) => {
    const environment = environmentOf(context);
    const program = await findProgram(environment.id);
    if (!program || program.status === 'archived') {
      throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    }
    // BR-F20-50: `other` needs a note of at least 10 characters.
    if (input.reason_code === 'other' && (input.note ?? '').length < 10) {
      throw invalid('note', 'required_for_other', { min_length: 10 });
    }
    const member = await findMember(environment.id, { customer_id: input.customer_id });
    if (member.status === 'opted_out' || member.status === 'closed') {
      throw loyaltyError('LOYALTY_MEMBER_SUSPENDED', 'customer_id', { status: member.status });
    }
    const key = input.idempotency_key ?? `adj:${newId()}`;
    const common = {
      program,
      memberId: member.id,
      entryType: input.source_type === 'import' ? ('import' as const) : ('adjust' as const),
      sourceType: input.source_type,
      reasonCode: input.reason_code,
      note: input.note ?? null,
      isNotePublic: input.is_note_public,
      key,
      actor: context.principal.actor,
    };
    const movement =
      input.points > 0
        ? await creditPoints({
            ...common,
            points: input.points,
            status: input.available_immediately ? 'available' : 'pending',
            availableAt: input.available_immediately
              ? new Date()
              : new Date(Date.now() + Math.max(program.pending_days, 1) * 86_400_000),
            expiresInDays: input.expires_in_days ?? null,
          })
        : await debitPoints({ ...common, points: -input.points, allowDebt: input.allow_debt });
    const balance = {
      available: movement.member.balance_available,
      pending: movement.member.balance_pending,
      held: movement.member.balance_held,
    };
    if (movement.created) {
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_points.adjust',
        action: 'execute',
        resource: { type: 'loyalty_member', id: member.id },
        context: {
          points: input.points,
          reason_code: input.reason_code,
          ledger_entry_id: movement.entry.id,
        },
      });
      await emit(context, 'loyalty.points_adjusted', member.id, {
        member_id: lmb(member.id),
        customer_id: cus(member.customer_id),
        ledger_entry_id: lle(movement.entry.id),
        points: input.points,
        reason_code: input.reason_code,
        note_public: input.is_note_public ? (input.note ?? null) : null,
        source_type: input.source_type,
        source_id: null,
        balance_after: balance,
      });
    }
    // BR-F20-40: adjustments count toward tiers only with `tier_count_adjustments`.
    if (movement.created && input.points > 0 && program.tier_count_adjustments) {
      await evaluateUpgrade(context, program, member.id, new Date());
    }
    return { ledger_entry_id: lle(movement.entry.id), balance_after: balance };
  }) satisfies OperationHandler<typeof loyaltyPointsAdjust>;

  const handlers = {
    programGet: (async (_input, context) => {
      const row = await requireProgram(environmentOf(context).id);
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramGet>,

    programCreate: (async (input, context) => {
      const environment = environmentOf(context);
      if (await findProgram(environment.id)) throw loyaltyError('LOYALTY_PROGRAM_EXISTS');
      const values = settingValues(input);
      assertSettings({ expiry_policy: 'fixed_lot', expiry_months: 12, ...values });
      const channelInputs = input.channels ?? [];
      const ids = new Set<string>();
      const resolved = [];
      for (const [index, channel] of channelInputs.entries()) {
        const found = await resolveChannel(
          environment.id,
          channel.channel_id,
          `channels.${String(index)}.channel_id`,
        );
        if (ids.has(found.id)) throw invalid(`channels.${String(index)}.channel_id`, 'duplicate');
        ids.add(found.id);
        resolved.push({ ...found, input: channel });
      }
      const [row] = await db
        .insert(schema.loyaltyProgram)
        .values({
          ...values,
          id: newId(),
          environment_id: environment.id,
          name: input.name,
          liability_currency: input.liability_currency,
          liability_point_value_amount: input.liability_point_value_amount,
          created_by_type: context.principal.actor.type as ProgramRow['created_by_type'],
          created_by_id: context.principal.actor.id,
          ...actor(context),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw loyaltyError('LOYALTY_PROGRAM_EXISTS');
      await createSystemRule(row.id, context);
      if (resolved.length > 0) {
        await db.insert(schema.loyaltyProgramChannel).values(
          resolved.map((channel) => ({
            ...channelValues(channel.input),
            id: newId(),
            environment_id: environment.id,
            program_id: row.id,
            channel_id: channel.id,
            currency: channel.currency,
            point_value_amount: channel.input.point_value_amount,
            ...actor(context),
          })),
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_program.create',
        action: 'create',
        resource: { type: 'loyalty_program', id: row.id, display: row.name },
        after: row,
        context: { channels: resolved.length },
      });
      await emit(context, 'loyalty.program.created', row.id, programEventData(row));
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramCreate>,

    programUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await requireProgram(environment.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      if (before.status === 'archived') throw stateError('archived', 'archived');
      const values = settingValues(input);
      assertSettings({ ...before, ...values });
      if (Object.keys(values).length === 0) return presentProgram(before);
      const [row] = await db
        .update(schema.loyaltyProgram)
        .set({ ...values, version: before.version + 1, ...actor(context) })
        .where(eq(schema.loyaltyProgram.id, before.id))
        .returning();
      if (!row) throw notFound();
      const changes = diffFields(before, row, Object.keys(values));
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_program.update',
        action: 'update',
        resource: { type: 'loyalty_program', id: row.id, display: row.name },
        before,
        after: row,
      });
      await emit(context, 'loyalty.program.updated', row.id, programEventData(row), changes);
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramUpdate>,

    programActivate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await requireProgram(environment.id, true);
      if (current.status !== 'draft') throw stateError(current.status, 'active');
      // BR-F20-01 (the system purchase rule joins the list with F20.4, tiers with F20.6).
      const problems: string[] = [];
      const channels = await channelsOf(current.id);
      if (!channels.some((channel) => channel.is_enabled)) problems.push('no_enabled_channel');
      if (!current.liability_currency || Number(current.liability_point_value_amount) <= 0) {
        problems.push('liability_value_missing');
      }
      if (problems.length > 0) throw invalid('status', 'activation_blocked', { problems });
      const enrollsAll =
        input.backfill_existing_customers && current.enrollment_mode === 'automatic';
      if (input.backfill_historical_orders_days > 0 && !enrollsAll) {
        throw invalid('backfill_historical_orders_days', 'needs_customer_backfill');
      }
      const row = await programTransition(
        context,
        ['draft'],
        'active',
        'loyalty_program.activate',
        'loyalty.program.activated',
        { launched_at: new Date(), paused_at: null },
      );
      let enrolled = 0;
      if (enrollsAll) {
        let after: string | null = null;
        for (;;) {
          const ids = await deps.customers.registeredAfter(environment.id, after, BACKFILL_PAGE);
          if (ids.length === 0) break;
          after = ids[ids.length - 1] ?? null;
          const inserted = await db
            .insert(schema.loyaltyMember)
            .values(
              ids.map((customerId) => ({
                id: newId(),
                environment_id: environment.id,
                program_id: row.id,
                customer_id: customerId,
                enrollment_source: 'auto_signup' as const,
                created_by_type: 'system' as const,
              })),
            )
            .onConflictDoNothing()
            .returning();
          for (const member of inserted) {
            await emit(context, 'loyalty.member.enrolled', member.id, memberEventData(member));
          }
          enrolled += inserted.length;
          if (ids.length < BACKFILL_PAGE) break;
        }
      }
      // BR-F20-03: the points job credits the orders of the last days (`drainOrderHistory`).
      if (input.backfill_historical_orders_days > 0) {
        const to = row.launched_at ?? new Date();
        const from = new Date(to.getTime() - input.backfill_historical_orders_days * DAY_MS);
        await db
          .insert(schema.loyaltyEventWork)
          .values({
            id: newId(),
            kind: 'order_history',
            subject_id: row.id,
            payload: { from: from.toISOString(), to: to.toISOString() },
            occurred_at: to,
          })
          .onConflictDoNothing();
      }
      return { ...(await presentProgram(row)), enrolled_count: enrolled };
    }) satisfies OperationHandler<typeof loyaltyProgramActivate>,

    programPause: (async (input, context) => {
      const row = await programTransition(
        context,
        ['active'],
        'paused',
        'loyalty_program.pause',
        'loyalty.program.paused',
        { paused_at: new Date() },
        input.reason ?? null,
      );
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramPause>,

    programResume: (async (input, context) => {
      const row = await programTransition(
        context,
        ['paused'],
        'active',
        'loyalty_program.resume',
        'loyalty.program.resumed',
        { paused_at: null },
        input.reason ?? null,
      );
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramResume>,

    programArchive: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await requireProgram(environment.id);
      if (!input.force) {
        // BR-F20-02: archiving needs every balance at zero, or `force`.
        const [held] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.loyaltyMember)
          .where(
            and(
              eq(schema.loyaltyMember.program_id, current.id),
              sql`(${schema.loyaltyMember.balance_available} <> 0 or ${schema.loyaltyMember.balance_pending} <> 0 or ${schema.loyaltyMember.balance_held} <> 0)`,
            ),
          );
        if ((held?.count ?? 0) > 0) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: { members_with_points: held?.count ?? 0 },
          });
        }
      }
      const row = await programTransition(
        context,
        ['active', 'paused'],
        'archived',
        'loyalty_program.archive',
        'loyalty.program.archived',
        {},
        input.force ? 'force' : null,
      );
      return presentProgram(row);
    }) satisfies OperationHandler<typeof loyaltyProgramArchive>,

    channelUpsert: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await requireProgram(environment.id, true);
      if (program.status === 'archived') throw stateError('archived', 'archived');
      const channel = await resolveChannel(environment.id, input.channel_id, 'channel_id');
      const values = channelValues(input);
      const [existing] = await db
        .select()
        .from(schema.loyaltyProgramChannel)
        .where(
          and(
            eq(schema.loyaltyProgramChannel.program_id, program.id),
            eq(schema.loyaltyProgramChannel.channel_id, channel.id),
          ),
        )
        .limit(1);
      const [row] = existing
        ? await db
            .update(schema.loyaltyProgramChannel)
            .set({ ...values, version: existing.version + 1, ...actor(context) })
            .where(eq(schema.loyaltyProgramChannel.id, existing.id))
            .returning()
        : await db
            .insert(schema.loyaltyProgramChannel)
            .values({
              ...values,
              id: newId(),
              environment_id: environment.id,
              program_id: program.id,
              channel_id: channel.id,
              currency: channel.currency,
              point_value_amount: input.point_value_amount,
              created_by_type: context.principal.actor.type as ChannelRow['created_by_type'],
              created_by_id: context.principal.actor.id,
              ...actor(context),
            })
            .returning();
      if (!row) throw notFound('channel_id');
      const bumped = await bumpProgram(program, context);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_program_channel.upsert',
        action: existing ? 'update' : 'create',
        resource: {
          type: 'loyalty_program_channel',
          id: row.id,
          parent: { type: 'loyalty_program', id: program.id },
        },
        before: existing ?? null,
        after: row,
      });
      await emit(context, 'loyalty.program.updated', program.id, programEventData(bumped), {
        [`channels.${chn(channel.id)}`]: [
          existing ? presentChannel(existing) : null,
          presentChannel(row),
        ],
      });
      return presentChannel(row);
    }) satisfies OperationHandler<typeof loyaltyProgramChannelUpsert>,

    channelDelete: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await requireProgram(environment.id, true);
      const channelId = await deps.channels.resolve(environment.id, input.channel_id);
      if (!channelId) throw notFound('channel_id');
      const [row] = await db
        .delete(schema.loyaltyProgramChannel)
        .where(
          and(
            eq(schema.loyaltyProgramChannel.program_id, program.id),
            eq(schema.loyaltyProgramChannel.channel_id, channelId),
          ),
        )
        .returning();
      if (!row) return { deleted: false };
      if (program.status === 'active') {
        const left = await channelsOf(program.id);
        if (!left.some((channel) => channel.is_enabled)) {
          throw invalid('channel_id', 'last_enabled_channel');
        }
      }
      const bumped = await bumpProgram(program, context);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_program_channel.delete',
        action: 'delete',
        resource: {
          type: 'loyalty_program_channel',
          id: row.id,
          parent: { type: 'loyalty_program', id: program.id },
        },
        before: row,
      });
      await emit(context, 'loyalty.program.updated', program.id, programEventData(bumped), {
        [`channels.${chn(channelId)}`]: [presentChannel(row), null],
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof loyaltyProgramChannelDelete>,

    memberList: (async (input, context) => {
      const environment = environmentOf(context);
      const resolved = resolveList(input, {
        sortable: [
          'created_at',
          'enrolled_at',
          'balance_available',
          'lifetime_points_earned',
          'last_activity_at',
        ],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const program = await findProgram(environment.id);
      const empty = {
        items: [],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      };
      if (!program) return empty;
      const customer = input.customer_id ? decodePublicId('cus', input.customer_id) : null;
      if (input.customer_id && !customer) throw invalid('customer_id', 'invalid_reference');
      const tier = input.tier_id ? decodePublicId('ltr', input.tier_id) : null;
      if (input.tier_id && !tier) throw invalid('tier_id', 'invalid_reference');
      const text = resolved.search?.trim() ?? '';
      if (text !== '' && !context.principal.permissions.has('customers:read')) {
        throw invalid('search', 'customers_read_required');
      }
      const matches =
        text === '' ? null : await deps.customers.search(environment.id, text, MEMBER_SEARCH_LIMIT);
      if (matches?.length === 0) return empty;
      const filter = {
        status: input.status ?? null,
        customer,
        tier,
        has_debt: input.has_debt ?? null,
        balance_min: input.balance_min ?? null,
        balance_max: input.balance_max ?? null,
        expiring_within_days: input.expiring_within_days ?? null,
        enrolled_from: input.enrolled_from ?? null,
        enrolled_to: input.enrolled_to ?? null,
        last_activity_from: input.last_activity_from ?? null,
        last_activity_to: input.last_activity_to ?? null,
        search: text === '' ? null : text,
      };
      const cursorQuery = { op: 'loyalty_member.list', filter, sort: resolved.sort };
      const after = resolved.after
        ? context.cursors.verify(resolved.after, cursorQuery)
        : undefined;
      const found = await db.execute<{
        id: string;
        created_at: Date;
        enrolled_at: Date;
        balance_available: number;
        lifetime_points_earned: number;
        last_activity_at: Date | null;
      }>(sql`
        select m.id, m.created_at, m.enrolled_at, m.balance_available, m.lifetime_points_earned,
          m.last_activity_at
        from loyalty_member m
        where m.program_id = ${program.id}
          ${input.status ? sql`and m.status = ${input.status}` : sql``}
          ${customer ? sql`and m.customer_id = ${customer}` : sql``}
          ${tier ? sql`and m.tier_id = ${tier}` : sql``}
          ${input.has_debt === true ? sql`and m.points_debt > 0` : sql``}
          ${input.has_debt === false ? sql`and m.points_debt = 0` : sql``}
          ${input.balance_min === undefined ? sql`` : sql`and m.balance_available >= ${input.balance_min}`}
          ${input.balance_max === undefined ? sql`` : sql`and m.balance_available <= ${input.balance_max}`}
          ${
            input.expiring_within_days === undefined
              ? sql``
              : sql`and m.next_expiry_on is not null
                  and m.next_expiry_on <= current_date + ${input.expiring_within_days}::int`
          }
          ${input.enrolled_from ? sql`and m.enrolled_at >= ${input.enrolled_from}::date` : sql``}
          ${input.enrolled_to ? sql`and m.enrolled_at < ${dayEnd(input.enrolled_to)}` : sql``}
          ${
            input.last_activity_from
              ? sql`and m.last_activity_at >= ${input.last_activity_from}::date`
              : sql``
          }
          ${
            input.last_activity_to
              ? sql`and m.last_activity_at < ${dayEnd(input.last_activity_to)}`
              : sql``
          }
          ${
            matches
              ? sql`and m.customer_id in (${sql.join(
                  matches.map((id) => sql`${id}`),
                  sql`, `,
                )})`
              : sql``
          }
          ${after ? sql`and ${keysetWhere(resolved.sort, after, MEMBER_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, MEMBER_SORT)}
        limit ${resolved.first + 1}`);
      const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyMember)
              .where(inArray(schema.loyaltyMember.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const customers = context.principal.permissions.has('customers:read')
        ? await deps.customers.find(
            environment.id,
            rows.map((row) => row.customer_id),
          )
        : new Map<string, LoyaltyCustomer>();
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentMember(row, customers.get(row.customer_id) ?? null)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof loyaltyMemberList>,

    memberGet: (async (input, context) => {
      if (!input.id && !input.customer_id) throw invalid('id', 'required');
      const row = await findMember(environmentOf(context).id, input);
      return presentMember(row, await customerOf(context, row));
    }) satisfies OperationHandler<typeof loyaltyMemberGet>,

    memberEnroll: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await findProgram(environment.id);
      if (!program || program.status === 'archived') {
        throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      }
      const customerId = decodePublicId('cus', input.customer_id);
      if (!customerId) throw notFound('customer_id');
      const customer = (await deps.customers.find(environment.id, [customerId])).get(customerId);
      if (!customer || customer.status !== 'active') throw notFound('customer_id');
      // BR-F20-03: only registered customers.
      if (customer.is_guest_profile) throw invalid('customer_id', 'guest_profile');
      const { row, created } = await enrollOne(program, customerId, input.source, context);
      if (created) {
        await writeAudit(deps.audit, context, {
          operation: 'loyalty_member.enroll',
          action: 'create',
          resource: { type: 'loyalty_member', id: row.id },
          after: row,
        });
        await emit(context, 'loyalty.member.enrolled', row.id, memberEventData(row));
      }
      return presentMember(
        row,
        context.principal.permissions.has('customers:read') ? customer : null,
      );
    }) satisfies OperationHandler<typeof loyaltyMemberEnroll>,

    memberSuspend: (async (input, context) =>
      memberTransition(
        context,
        input.id,
        ['active'],
        'suspended',
        'loyalty_member.suspend',
        'loyalty.member.suspended',
        { suspended_reason: input.reason },
        input.reason,
      )) satisfies OperationHandler<typeof loyaltyMemberSuspend>,

    memberReactivate: (async (input, context) =>
      memberTransition(
        context,
        input.id,
        ['suspended'],
        'active',
        'loyalty_member.reactivate',
        'loyalty.member.reactivated',
        { suspended_reason: null },
      )) satisfies OperationHandler<typeof loyaltyMemberReactivate>,

    memberOptOut: (async (input, context) => {
      const environment = environmentOf(context);
      const member = await findMember(environment.id, { id: input.id }, true);
      if (member.status !== 'active') throw stateError(member.status, 'opted_out');
      const program = await requireProgram(environment.id);
      // BR-F20-04: the whole balance expires with the opt-out, unless the merchant keeps it.
      const expired = input.expire_balance
        ? await expireAll(
            program,
            member.id,
            'opt_out',
            `expire:opt_out:${member.id}:${String(member.version)}`,
            context.principal.actor,
          )
        : null;
      if (expired) await emitExpired(context, expired, 'opt_out');
      return memberTransition(
        context,
        input.id,
        ['active'],
        'opted_out',
        'loyalty_member.opt_out',
        'loyalty.member.opted_out',
        { opted_out_at: new Date() },
        'opt_out',
      );
    }) satisfies OperationHandler<typeof loyaltyMemberOptOut>,

    pointsAdjust,

    pointsAdjustBulk: (async (input, context) => {
      const results = [];
      for (const [index, item] of input.items.entries()) {
        // Each item in its own savepoint: a refused one leaves the others in place.
        try {
          const done = await db.transaction(() => pointsAdjust(item, context));
          results.push({ index, ok: true, ...done, error: null });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          const problem = error.items[0];
          const reason = problem?.details?.['reason'];
          results.push({
            index,
            ok: false,
            ledger_entry_id: null,
            balance_after: null,
            error: {
              code: problem?.code ?? 'INTERNAL',
              field: problem?.field ?? null,
              reason: typeof reason === 'string' ? reason : null,
            },
          });
        }
      }
      const succeeded = results.filter((result) => result.ok).length;
      return { succeeded, failed: results.length - succeeded, results };
    }) satisfies OperationHandler<typeof loyaltyPointsAdjustBulk>,

    memberSetTier: (async (input, context) => {
      const row = await tiers.setTier(input, context);
      return presentMember(row, await customerOf(context, row));
    }) satisfies OperationHandler<typeof loyaltyMemberSetTier>,

    ledgerList: (async (input, context) => {
      const environment = environmentOf(context);
      const resolved = resolveList(input, {
        sortable: ['occurred_at'],
        defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
      });
      const program = await findProgram(environment.id);
      const empty = {
        items: [],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      };
      if (!program) return empty;
      let memberId: string | null = null;
      if (input.member_id || input.customer_id) {
        memberId = (
          await findMember(environment.id, {
            id: input.member_id,
            customer_id: input.member_id ? undefined : input.customer_id,
          })
        ).id;
      }
      const orderId = input.order_id ? (decodePublicId('ord', input.order_id) ?? null) : null;
      if (input.order_id && !orderId) throw invalid('order_id', 'invalid_reference');
      const cursorQuery = {
        op: 'loyalty_ledger.list',
        filter: {
          member: memberId,
          entry_type: input.entry_type ?? null,
          source_type: input.source_type ?? null,
          order: orderId,
        },
        sort: resolved.sort,
      };
      const after = resolved.after
        ? context.cursors.verify(resolved.after, cursorQuery)
        : undefined;
      const found = await db.execute<{ id: string; occurred_at: Date }>(sql`
        select l.id, l.occurred_at from loyalty_points_ledger l
        where l.program_id = ${program.id}
          ${memberId ? sql`and l.member_id = ${memberId}` : sql``}
          ${input.entry_type ? sql`and l.entry_type = ${input.entry_type}` : sql``}
          ${input.source_type ? sql`and l.source_type = ${input.source_type}` : sql``}
          ${orderId ? sql`and l.order_id = ${orderId}` : sql``}
          ${after ? sql`and ${keysetWhere(resolved.sort, after, LEDGER_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, LEDGER_SORT)}
        limit ${resolved.first + 1}`);
      const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyPointsLedger)
              .where(inArray(schema.loyaltyPointsLedger.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentEntry(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof loyaltyLedgerList>,

    lotList: (async (input, context) => {
      const member = await findMember(environmentOf(context).id, { id: input.member_id });
      const rows = await db
        .select()
        .from(schema.loyaltyPointsLot)
        .where(
          and(
            eq(schema.loyaltyPointsLot.member_id, member.id),
            input.status && input.status.length > 0
              ? inArray(schema.loyaltyPointsLot.status, input.status)
              : undefined,
          ),
        )
        .orderBy(
          sql`${schema.loyaltyPointsLot.expires_at} asc nulls last`,
          schema.loyaltyPointsLot.available_at,
          schema.loyaltyPointsLot.id,
        );
      return { items: rows.map(presentLot) };
    }) satisfies OperationHandler<typeof loyaltyLotList>,

    memberRecalculate: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findMember(environment.id, { id: input.id }, true);
      const [totals] = await db
        .select({
          earned: sql<number>`coalesce(sum(${schema.loyaltyPointsLedger.points}) filter (where ${schema.loyaltyPointsLedger.entry_type} in ('earn', 'adjust', 'import') and ${schema.loyaltyPointsLedger.points} > 0), 0)::int`,
          expired: sql<number>`coalesce(-sum(${schema.loyaltyPointsLedger.points} + ${schema.loyaltyPointsLedger.unallocated_points}) filter (where ${schema.loyaltyPointsLedger.entry_type} = 'expire'), 0)::int`,
          redeemed: sql<number>`coalesce(-sum(${schema.loyaltyPointsLedger.points}) filter (where ${schema.loyaltyPointsLedger.entry_type} = 'redeem'), 0)::int`,
        })
        .from(schema.loyaltyPointsLedger)
        .where(eq(schema.loyaltyPointsLedger.member_id, before.id));
      const row = await refreshMemberCaches(before.id, {
        lifetime_points_earned: totals?.earned ?? 0,
        lifetime_points_expired: totals?.expired ?? 0,
        lifetime_points_redeemed: totals?.redeemed ?? 0,
        ...actor(context),
      });
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_member.recalculate',
        action: 'update',
        resource: { type: 'loyalty_member', id: row.id },
        before,
        after: row,
      });
      return presentMember(row, await customerOf(context, row));
    }) satisfies OperationHandler<typeof loyaltyMemberRecalculate>,
  };

  // -------------------------------------------------------------------------------------------
  // F20.10 storefront (§9.6), part 1

  function shopper(context: OperationContext): string {
    const customerId = context.customer?.customerId;
    if (!customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
    return customerId;
  }

  async function programChannelOf(environmentId: string, ref: string | undefined) {
    if (ref === undefined) return undefined;
    const channelId = await deps.channels.resolve(environmentId, ref);
    if (!channelId) throw notFound('channel');
    const [row] = await db
      .select()
      .from(schema.loyaltyProgramChannel)
      .where(
        and(
          eq(schema.loyaltyProgramChannel.channel_id, channelId),
          eq(schema.loyaltyProgramChannel.is_enabled, true),
        ),
      )
      .limit(1);
    return row;
  }

  async function summaryOf(
    program: ProgramRow,
    member: MemberRow,
    programChannel: schema.LoyaltyProgramChannelRow | undefined,
    locale: string | undefined,
  ): Promise<LoyaltySummary> {
    const pending = await db
      .select({
        points: schema.loyaltyPointsLot.points_remaining,
        available_at: schema.loyaltyPointsLot.available_at,
        order_id: schema.loyaltyPointsLot.order_id,
      })
      .from(schema.loyaltyPointsLot)
      .where(
        and(
          eq(schema.loyaltyPointsLot.member_id, member.id),
          eq(schema.loyaltyPointsLot.status, 'pending'),
        ),
      )
      .orderBy(sql`${schema.loyaltyPointsLot.available_at} asc nulls last`);
    const value = programChannel
      ? { amount: programChannel.point_value_amount, currency: programChannel.currency }
      : { amount: program.liability_point_value_amount, currency: program.liability_currency };
    const spendable = Math.max(0, member.balance_available - member.balance_held);
    return {
      program: {
        points_name: program.points_name,
        points_name_singular: program.points_name_singular,
      },
      status: member.status,
      balance_available: member.balance_available,
      balance_pending: member.balance_pending,
      balance_held: member.balance_held,
      points_debt: member.points_debt,
      lifetime_points: member.lifetime_points_earned,
      balance_value: {
        amount: (Number(value.amount) * spendable).toFixed(2),
        currency: value.currency.trim(),
      },
      ...(await tierSummary(program, member, locale)),
      points_expiring_next:
        member.next_expiry_on !== null && member.next_expiry_points !== null
          ? { points: member.next_expiry_points, expires_on: member.next_expiry_on }
          : null,
      pending_schedule: pending.map((lot) => ({
        points: lot.points,
        available_on: lot.available_at ? lot.available_at.toISOString().slice(0, 10) : null,
        order_id: lot.order_id ? encodePublicId('ord', lot.order_id) : null,
      })),
      referral: null,
      rewards_available: await rewardsAvailable(
        program,
        member,
        programChannel?.channel_id ?? null,
      ),
      earn_preview: await earnPreview(program, new Date()),
      claimed_rule_ids: (await claimedRules(member.id)).map(ler),
    };
  }

  async function myMember(environmentId: string, customerId: string) {
    const program = await findProgram(environmentId);
    if (!program || program.status === 'archived') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    const [member] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.customer_id, customerId),
        ),
      )
      .limit(1);
    return { program, member };
  }

  return {
    ...handlers,

    storefrontProgram: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await findProgram(environment.id);
      if (!program || (program.status !== 'active' && program.status !== 'paused')) {
        throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      }
      const programChannel = await programChannelOf(environment.id, input.channel);
      if (!programChannel) throw loyaltyError('LOYALTY_CHANNEL_DISABLED', 'channel');
      const locale = localeOf(context);
      const texts = await localizedOne('program', program, locale);
      const rewards = await liveRewards(program.id, programChannel.channel_id, new Date());
      const products = await freeProducts(rewards, locale);
      return {
        name: texts.name,
        points_name: texts.points_name,
        points_name_singular: texts.points_name_singular,
        enrollment_mode: program.enrollment_mode,
        earn_rate: {
          points_per_unit: programChannel.earn_points_per_unit,
          currency: programChannel.currency.trim(),
        },
        point_value: {
          amount: programChannel.point_value_amount,
          currency: programChannel.currency.trim(),
        },
        ways_to_earn: [
          {
            rule_id: null,
            rule_type: 'purchase',
            name: null,
            description: null,
            points_per_unit: programChannel.earn_points_per_unit,
            points: null,
            multiplier: null,
            ends_at: null,
            action: null,
          },
          ...(await storefrontRules(program.id, new Date(), locale)),
        ],
        tier_metric: program.tier_metric,
        tier_period: program.tier_period,
        tiers: (await localized('tier', await activeTiers(program.id), locale)).map(storefrontTier),
        rewards: (await localized('reward', rewards, locale)).map((reward) =>
          storefrontReward(reward, programChannel.currency, products),
        ),
        terms_url: program.terms_url,
        description: program.description,
      };
    }) satisfies OperationHandler<typeof storefrontLoyaltyProgram>,

    storefrontMe: (async (input, context) => {
      const environment = environmentOf(context);
      const { program, member } = await myMember(environment.id, shopper(context));
      if (!member || member.status === 'closed' || member.status === 'opted_out') {
        throw loyaltyError('LOYALTY_NOT_MEMBER');
      }
      return summaryOf(
        program,
        member,
        await programChannelOf(environment.id, input.channel),
        localeOf(context),
      );
    }) satisfies OperationHandler<typeof storefrontLoyaltyMe>,

    storefrontEnroll: (async (input, context) => {
      const environment = environmentOf(context);
      const customerId = shopper(context);
      const program = await findProgram(environment.id);
      if (program?.status !== 'active') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const customer = (await deps.customers.find(environment.id, [customerId])).get(customerId);
      if (!customer || customer.status !== 'active')
        throw new ApiError({ code: 'UNAUTHENTICATED' });
      if (customer.is_guest_profile) throw invalid('customer', 'guest_profile');
      const { row, created } = await enrollOne(program, customerId, 'storefront_opt_in', context);
      if (created) {
        await writeAudit(deps.audit, context, {
          operation: 'storefront_loyalty.enroll',
          action: 'create',
          resource: { type: 'loyalty_member', id: row.id },
          after: row,
        });
        await emit(context, 'loyalty.member.enrolled', row.id, memberEventData(row));
      }
      return summaryOf(
        program,
        row,
        await programChannelOf(environment.id, input.channel),
        localeOf(context),
      );
    }) satisfies OperationHandler<typeof storefrontLoyaltyEnroll>,

    storefrontClaimSocial: (async (input, context) => {
      const environment = environmentOf(context);
      const { program, member } = await myMember(environment.id, shopper(context));
      if (program.status !== 'active') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      if (member?.status !== 'active') throw loyaltyError('LOYALTY_NOT_MEMBER');
      const ruleId = decodePublicId('ler', input.rule_id);
      const claimed = ruleId
        ? await claimSocial(
            {
              id: environment.id,
              organization_id: environment.organizationId,
              store_id: environment.storeId,
              type: environment.kind,
            },
            program,
            member,
            ruleId,
            new Date(),
          )
        : null;
      if (!claimed) throw loyaltyError('LOYALTY_RULE_INVALID', 'rule_id');
      return {
        ledger_entry_id: claimed.entryId ? lle(claimed.entryId) : null,
        points: claimed.points,
      };
    }) satisfies OperationHandler<typeof storefrontLoyaltyClaimSocial>,

    storefrontOptOut: (async (_input, context) => {
      const environment = environmentOf(context);
      const { member } = await myMember(environment.id, shopper(context));
      if (member?.status !== 'active') throw loyaltyError('LOYALTY_NOT_MEMBER');
      await handlers.memberOptOut({ id: lmb(member.id), expire_balance: true }, context);
      return { ok: true as const };
    }) satisfies OperationHandler<typeof storefrontLoyaltyOptOut>,

    storefrontLedger: (async (input, context) => {
      const environment = environmentOf(context);
      const { member } = await myMember(environment.id, shopper(context));
      if (!member) throw loyaltyError('LOYALTY_NOT_MEMBER');
      const page = await handlers.ledgerList({ ...input, member_id: lmb(member.id) }, context);
      const lotIds = page.items.flatMap((item) => (item.lot_id ? [item.lot_id] : []));
      const lots =
        lotIds.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyPointsLot)
              .where(
                inArray(
                  schema.loyaltyPointsLot.id,
                  lotIds.flatMap((id) => decodePublicId('llt', id) ?? []),
                ),
              );
      const lotById = new Map(lots.map((lot) => [encodePublicId('llt', lot.id), lot]));
      return {
        items: page.items.map((item) => {
          const lot = item.lot_id ? lotById.get(item.lot_id) : undefined;
          return {
            id: item.id,
            occurred_at: item.occurred_at,
            entry_type: item.entry_type,
            points: item.points,
            status: item.credit_status,
            reason_code: item.reason_code,
            note: item.is_note_public ? item.note : null,
            order_id: item.order_id,
            available_at: lot?.available_at ? lot.available_at.toISOString() : null,
            expires_at: lot?.expires_at ? lot.expires_at.toISOString() : null,
          };
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof storefrontLoyaltyLedger>,
  };
}

/** §5.6 `storefront_action`: the page, network and label of a `social_follow` rule. */
function storefrontAction(action: Record<string, unknown> | null) {
  if (!action) return null;
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
  return {
    url: text(action['url']),
    network: text(action['network']),
    cta: text(action['cta']),
  };
}

/** §9.6 `ways_to_earn`: the live rules shown in the storefront, by priority (F20.4). */
async function storefrontRules(programId: string, now: Date, locale: string | undefined) {
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, programId),
        eq(schema.loyaltyEarnRule.is_active, true),
        eq(schema.loyaltyEarnRule.show_in_storefront, true),
        eq(schema.loyaltyEarnRule.is_system, false),
        sql`(${schema.loyaltyEarnRule.starts_at} is null or ${schema.loyaltyEarnRule.starts_at} <= ${now})`,
        sql`(${schema.loyaltyEarnRule.ends_at} is null or ${schema.loyaltyEarnRule.ends_at} > ${now})`,
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority), asc(schema.loyaltyEarnRule.created_at));
  return (await localized('earn_rule', rules, locale)).map((rule) => ({
    rule_id: ler(rule.id),
    rule_type: rule.rule_type,
    name: rule.name,
    description: rule.description,
    points_per_unit: rule.points_per_unit_override,
    points: rule.points_fixed,
    multiplier: rule.multiplier,
    ends_at: rule.ends_at?.toISOString() ?? null,
    action: storefrontAction(rule.storefront_action),
  }));
}
