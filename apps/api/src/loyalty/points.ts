import { encodePublicId, loyaltyError } from '@commerce/contracts';
import { and, asc, db, eq, inArray, newId, schema, sql } from '@commerce/db';

// F20 §8.3 crediting, §8.5 FIFO debit and BR-F20-04 expiry of a whole balance (slice F20.2). Every
// movement is one append-only ledger row; lots carry what is left of each credit. The member's
// balance caches are rebuilt from the lots after each movement, so they cannot drift.

type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type LedgerRow = schema.LoyaltyPointsLedgerRow;
type LotRow = schema.LoyaltyPointsLotRow;
type Actor = { type: string; id: string | null };

export const lle = (id: string) => encodePublicId('lle', id);
export const llt = (id: string) => encodePublicId('llt', id);

export type Movement = {
  entry: LedgerRow;
  member: MemberRow;
  /** False when the idempotency key had been used: `entry` is the first result. */
  created: boolean;
};

type Common = {
  program: ProgramRow;
  memberId: string;
  entryType: LedgerRow['entry_type'];
  sourceType: LedgerRow['source_type'];
  sourceId?: string | null;
  orderId?: string | null;
  relatedEntryId?: string | null;
  ruleType?: string | null;
  earnRuleId?: string | null;
  reasonCode?: string | null;
  note?: string | null;
  isNotePublic?: boolean;
  breakdown?: Record<string, unknown> | null;
  key: string;
  actor: Actor;
};

async function existing(key: string): Promise<LedgerRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.loyaltyPointsLedger)
    .where(eq(schema.loyaltyPointsLedger.idempotency_key, key))
    .limit(1);
  return row;
}

async function lockMember(memberId: string): Promise<MemberRow> {
  const [row] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.id, memberId))
    .for('update')
    .limit(1);
  if (!row) throw loyaltyError('LOYALTY_NOT_MEMBER');
  return row;
}

async function memberById(memberId: string): Promise<MemberRow> {
  const [row] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.id, memberId))
    .limit(1);
  if (!row) throw loyaltyError('LOYALTY_NOT_MEMBER');
  return row;
}

/** End of the UTC day `months` after `from` (BR-F20-55 `fixed_lot`). */
function addMonthsEndOfDay(from: Date, months: number): Date {
  const date = new Date(from);
  date.setUTCMonth(date.getUTCMonth() + months);
  date.setUTCHours(23, 59, 59, 999);
  return date;
}

/** `compute_expiry` of §8.6, or the caller's override in days. */
export function computeExpiry(
  program: ProgramRow,
  availableAt: Date,
  overrideDays?: number | null,
): Date | null {
  if (overrideDays !== undefined && overrideDays !== null && overrideDays > 0) {
    return new Date(availableAt.getTime() + overrideDays * 86_400_000);
  }
  if (program.expiry_policy !== 'fixed_lot' || program.expiry_months === null) return null;
  return addMonthsEndOfDay(availableAt, program.expiry_months);
}

/**
 * The balance caches of a member rebuilt from its open lots (available, pending, next expiry).
 * `held` belongs to checkout holds (F20.9) and is left as it is.
 */
export async function refreshMemberCaches(
  memberId: string,
  extra: Partial<MemberRow> = {},
): Promise<MemberRow> {
  const lots = await db
    .select({
      status: schema.loyaltyPointsLot.status,
      remaining: schema.loyaltyPointsLot.points_remaining,
      expires_at: schema.loyaltyPointsLot.expires_at,
    })
    .from(schema.loyaltyPointsLot)
    .where(
      and(
        eq(schema.loyaltyPointsLot.member_id, memberId),
        inArray(schema.loyaltyPointsLot.status, ['pending', 'available']),
      ),
    );
  let available = 0;
  let pending = 0;
  let nextDate: string | null = null;
  let nextPoints = 0;
  for (const lot of lots) {
    if (lot.status === 'pending') {
      pending += lot.remaining;
      continue;
    }
    available += lot.remaining;
    if (lot.expires_at && lot.remaining > 0) {
      const day = lot.expires_at.toISOString().slice(0, 10);
      if (nextDate === null || day < nextDate) {
        nextDate = day;
        nextPoints = lot.remaining;
      } else if (day === nextDate) {
        nextPoints += lot.remaining;
      }
    }
  }
  const [row] = await db
    .update(schema.loyaltyMember)
    .set({
      ...extra,
      balance_available: available,
      balance_pending: pending,
      next_expiry_on: nextDate,
      next_expiry_points: nextDate === null ? null : nextPoints,
      version: sql`${schema.loyaltyMember.version} + 1`,
    })
    .where(eq(schema.loyaltyMember.id, memberId))
    .returning();
  if (!row) throw loyaltyError('LOYALTY_NOT_MEMBER');
  return row;
}

function ledgerValues(input: Common, member: MemberRow) {
  return {
    environment_id: member.environment_id,
    program_id: input.program.id,
    member_id: member.id,
    customer_id: member.customer_id,
    entry_type: input.entryType,
    source_type: input.sourceType,
    source_id: input.sourceId ?? null,
    order_id: input.orderId ?? null,
    related_entry_id: input.relatedEntryId ?? null,
    rule_type: input.ruleType ?? null,
    earn_rule_id: input.earnRuleId ?? null,
    reason_code: input.reasonCode ?? null,
    note: input.note ?? null,
    is_note_public: input.isNotePublic ?? false,
    breakdown: input.breakdown ?? null,
    idempotency_key: input.key,
    actor_type: input.actor.type as LedgerRow['actor_type'],
    actor_id: input.actor.id,
  };
}

/** §5.1 `inactivity_activity_types`: whether an entry restarts the member's inactivity clock. */
function isActivity(input: Common): boolean {
  const types = input.program.inactivity_activity_types;
  if (input.entryType === 'redeem') return types.includes('redeem');
  if (input.entryType !== 'earn') return false;
  return (
    types.includes('earn_any') || (input.sourceType === 'order' && types.includes('earn_purchase'))
  );
}

/** §8.3: a credit of `points` > 0, available now or pending until `availableAt`. */
export async function creditPoints(
  input: Common & {
    points: number;
    status: 'available' | 'pending';
    availableAt: Date | null;
    expiresInDays?: number | null;
    /** F20.4 `expiry_months_override` of the earning rule. */
    expiryMonthsOverride?: number | null;
    countsAsEarned?: boolean;
    /** Whether the credit may count as activity for `inactivity` expiry (`inactivity_activity_types`). */
    countsAsActivity?: boolean;
  },
): Promise<Movement> {
  const found = await existing(input.key);
  if (found) return { entry: found, member: await memberById(found.member_id), created: false };
  const member = await lockMember(input.memberId);
  const now = new Date();
  const repaid =
    input.status === 'available' && member.points_debt > 0
      ? Math.min(input.points, member.points_debt)
      : 0;
  const lotPoints = input.points - repaid;
  const entryId = newId();
  const lotId = lotPoints > 0 ? newId() : null;
  const available = member.balance_available + (input.status === 'available' ? lotPoints : 0);
  const pending = member.balance_pending + (input.status === 'pending' ? lotPoints : 0);
  const [entry] = await db
    .insert(schema.loyaltyPointsLedger)
    .values({
      ...ledgerValues(input, member),
      id: entryId,
      points: input.points,
      credit_status: input.status,
      lot_id: lotId,
      debt_repaid_points: repaid,
      balance_after_available: available,
      balance_after_pending: pending,
      occurred_at: now,
    })
    .returning();
  if (!entry) throw loyaltyError('LOYALTY_NOT_MEMBER');
  if (lotId) {
    const availableAt = input.status === 'available' ? now : input.availableAt;
    await db.insert(schema.loyaltyPointsLot).values({
      id: lotId,
      environment_id: member.environment_id,
      member_id: member.id,
      ledger_entry_id: entryId,
      source_type: input.sourceType,
      order_id: input.orderId ?? null,
      points_original: lotPoints,
      points_remaining: lotPoints,
      status: input.status,
      earned_at: now,
      available_at: availableAt,
      expires_at:
        input.status === 'available' && availableAt
          ? input.expiryMonthsOverride
            ? addMonthsEndOfDay(availableAt, input.expiryMonthsOverride)
            : computeExpiry(input.program, availableAt, input.expiresInDays)
          : null,
    });
  }
  const updated = await refreshMemberCaches(member.id, {
    points_debt: member.points_debt - repaid,
    ...(input.countsAsActivity && isActivity(input) ? { last_activity_at: now } : {}),
    ...(input.countsAsEarned === false
      ? {}
      : { lifetime_points_earned: member.lifetime_points_earned + input.points }),
  });
  return { entry, member: updated, created: true };
}

/** §8.5: a debit of `points` > 0, oldest expiry first; pending lots only through `preferLotId`. */
export async function debitPoints(
  input: Common & {
    points: number;
    allowDebt: boolean;
    preferLotId?: string | null;
    /** Pending lots too (a whole balance ending, BR-F20-04). */
    includePending?: boolean;
    countsAsRedeemed?: boolean;
  },
): Promise<Movement> {
  const found = await existing(input.key);
  if (found) return { entry: found, member: await memberById(found.member_id), created: false };
  const member = await lockMember(input.memberId);
  const now = new Date();
  let remaining = input.points;
  const allocations: { lot_id: string; points: number }[] = [];
  const touched: { lot: LotRow; take: number }[] = [];
  const lots = await db
    .select()
    .from(schema.loyaltyPointsLot)
    .where(
      and(
        eq(schema.loyaltyPointsLot.member_id, member.id),
        sql`${schema.loyaltyPointsLot.points_remaining} > 0`,
        input.includePending
          ? inArray(schema.loyaltyPointsLot.status, ['pending', 'available'])
          : input.preferLotId
            ? sql`(${schema.loyaltyPointsLot.status} = 'available' or (${schema.loyaltyPointsLot.id} = ${input.preferLotId} and ${schema.loyaltyPointsLot.status} = 'pending'))`
            : eq(schema.loyaltyPointsLot.status, 'available'),
      ),
    )
    .orderBy(
      sql`${schema.loyaltyPointsLot.id} = ${input.preferLotId ?? null} desc nulls last`,
      sql`${schema.loyaltyPointsLot.expires_at} asc nulls last`,
      asc(schema.loyaltyPointsLot.available_at),
      asc(schema.loyaltyPointsLot.id),
    )
    .for('update');
  for (const lot of lots) {
    if (remaining === 0) break;
    const take = Math.min(remaining, lot.points_remaining);
    remaining -= take;
    allocations.push({ lot_id: lot.id, points: take });
    touched.push({ lot, take });
  }
  const unallocated = remaining;
  let breakdown = input.breakdown ?? null;
  let debt = member.points_debt;
  if (unallocated > 0) {
    if (!input.allowDebt && input.entryType !== 'earn_reversal') {
      throw loyaltyError('LOYALTY_INSUFFICIENT_POINTS', 'points', {
        available: member.balance_available,
        requested: input.points,
      });
    }
    if (input.program.negative_balance_policy === 'allow_debt') debt += unallocated;
    else breakdown = { ...(breakdown ?? {}), written_off: unallocated };
  }
  const allocatedAvailable = touched
    .filter(({ lot }) => lot.status === 'available')
    .reduce((sum, { take }) => sum + take, 0);
  const allocatedPending = input.points - unallocated - allocatedAvailable;
  const [entry] = await db
    .insert(schema.loyaltyPointsLedger)
    .values({
      ...ledgerValues({ ...input, breakdown }, member),
      id: newId(),
      points: -input.points,
      lot_allocations: allocations,
      unallocated_points: unallocated,
      balance_after_available: member.balance_available - allocatedAvailable,
      balance_after_pending: member.balance_pending - allocatedPending,
      occurred_at: now,
    })
    .returning();
  if (!entry) throw loyaltyError('LOYALTY_NOT_MEMBER');
  const expiring = input.entryType === 'expire';
  const reversing = input.entryType === 'earn_reversal';
  for (const { lot, take } of touched) {
    const left = lot.points_remaining - take;
    const closedStatus = expiring ? 'expired' : reversing ? 'reversed' : 'consumed';
    await db
      .update(schema.loyaltyPointsLot)
      .set({
        points_remaining: left,
        ...(expiring ? { points_expired: lot.points_expired + take } : {}),
        ...(reversing ? { points_reversed: lot.points_reversed + take } : {}),
        ...(left === 0 ? { status: closedStatus, closed_at: now } : {}),
        version: lot.version + 1,
      })
      .where(eq(schema.loyaltyPointsLot.id, lot.id));
  }
  const updated = await refreshMemberCaches(member.id, {
    points_debt: debt,
    ...(expiring
      ? { lifetime_points_expired: member.lifetime_points_expired + input.points - unallocated }
      : {}),
    ...(input.countsAsRedeemed
      ? { lifetime_points_redeemed: member.lifetime_points_redeemed + input.points }
      : {}),
    ...(isActivity(input) ? { last_activity_at: now } : {}),
  });
  return { entry, member: updated, created: true };
}

/**
 * BR-F20-04 / BR-F20-06: every open lot (available and pending) of a member expires in one
 * `expire` entry. Answers null when there was nothing to expire.
 */
export async function expireAll(
  program: ProgramRow,
  memberId: string,
  reason: 'opt_out' | 'account_closed' | 'program_archived',
  key: string,
  actor: Actor,
): Promise<(Movement & { lotIds: string[] }) | null> {
  const lots = await db
    .select({ id: schema.loyaltyPointsLot.id, remaining: schema.loyaltyPointsLot.points_remaining })
    .from(schema.loyaltyPointsLot)
    .where(
      and(
        eq(schema.loyaltyPointsLot.member_id, memberId),
        inArray(schema.loyaltyPointsLot.status, ['pending', 'available']),
        sql`${schema.loyaltyPointsLot.points_remaining} > 0`,
      ),
    );
  const total = lots.reduce((sum, lot) => sum + lot.remaining, 0);
  if (total === 0) return null;
  const movement = await debitPoints({
    program,
    memberId,
    points: total,
    allowDebt: true,
    includePending: true,
    entryType: 'expire',
    sourceType: 'system',
    reasonCode: reason,
    key,
    actor,
  });
  return { ...movement, lotIds: lots.map((lot) => lot.id) };
}
