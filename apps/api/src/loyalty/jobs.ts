import { encodePublicId } from '@commerce/contracts';
import { and, db, eq, inArray, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { awardAnniversaries, awardBirthdays } from './birthdays.js';
import { awardSignups, drainEventWork } from './engagement.js';
import { resolveLoyaltyDependencies, type LoyaltyDependencies } from './ports.js';
import {
  drainGuestClaims,
  drainOrderHistory,
  drainOrderWork,
  guestOrdersOf,
  readerContext,
} from './order-earn.js';
import { referralTick } from './referrals.js';
import { releaseExpiredHolds } from './checkout-points.js';
import { expireRedemptions } from './rewards.js';
import { tierDaily } from './tiers.js';
import { computeExpiry, debitPoints, llt, lle, refreshMemberCaches } from './points.js';

// F20 §8.6 points jobs (slices F20.2, F20.3; tiers F20.6): pending lots that are due become available, lots past their
// expiry and balances of inactive members expire, and members are warned before points expire.
// Every step is idempotent (ledger keys, lot status, the lot's `expiry_warnings_sent`), so the
// job runs every 15 minutes rather than at fixed store-time hours.

export const LOYALTY_POINTS_JOB = 'loyalty.points';
const DAY_MS = 86_400_000;
const BATCH = 1_000;
const SYSTEM = { type: 'system', id: null } as const;

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type Program = schema.LoyaltyProgramRow;

const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const day = (date: Date) => date.toISOString().slice(0, 10);

export type PointsTickResult = {
  released: number;
  expired: number;
  warned: number;
  tiers?: number;
};

/** Every environment with an active or paused program, each in its own scope. */
export async function loyaltyPointsTick(
  now: Date = new Date(),
  handlers?: OperationHandlers,
  deps: Pick<
    LoyaltyDependencies,
    'customers' | 'channels' | 'catalogue'
  > = resolveLoyaltyDependencies(),
): Promise<PointsTickResult> {
  const environments = await runCrossEnv('loyalty_points_scan', async () => {
    const found = await db.execute<Environment>(sql`
      select e.id, e.organization_id, e.store_id, e.type
        from loyalty_program p join environment e on e.id = p.environment_id
       where p.status in ('active', 'paused')`);
    return found.rows;
  });
  const total: PointsTickResult = { released: 0, expired: 0, warned: 0 };
  for (const environment of environments) {
    const result = await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.id,
      },
      () => tickEnvironment(environment, now, handlers, deps),
    );
    total.released += result.released;
    total.expired += result.expired;
    total.warned += result.warned;
    total.tiers = (total.tiers ?? 0) + (result.tiers ?? 0);
  }
  return total;
}

async function tickEnvironment(
  environment: Environment,
  now: Date,
  handlers: OperationHandlers | undefined,
  deps: Pick<LoyaltyDependencies, 'customers' | 'channels' | 'catalogue'>,
): Promise<PointsTickResult> {
  const [program] = await db.select().from(schema.loyaltyProgram).limit(1);
  if (!program) return { released: 0, expired: 0, warned: 0 };
  // F20.3: queued order events first, so their lots take part in this run.
  // F20.3 BR-F20-16: claimed guest orders join the order work first.
  if (handlers) {
    const context = readerContext(environment, ['orders:read']);
    await drainGuestClaims(guestOrdersOf(handlers, context), program, now);
    // BR-F20-03: the orders of before the activation, when asked for.
    await drainOrderHistory(handlers, context, now);
  }
  if (handlers) await drainOrderWork(handlers, environment, program, now, deps);
  // F20.4: signup bonuses of members who joined while the rule was live.
  await awardSignups(environment, program, now);
  // F20.4 / F20.7: birthday points and the tier's birthday gift.
  await awardBirthdays(deps, environment, program, now);
  await awardAnniversaries(deps, environment, program, now);
  await drainEventWork(environment, program, now);
  const released = await releasePending(environment, program, now);
  const expired =
    program.expiry_policy === 'fixed_lot'
      ? await expireLots(environment, program, now)
      : program.expiry_policy === 'inactivity'
        ? await expireInactive(environment, program, now)
        : 0;
  const warned = await warnExpiring(environment, program, now);
  // F20.8: unused reward codes past their end.
  await expireRedemptions(environment, program, now);
  // F20.9 BR-F20-33: checkout holds nobody released.
  await releaseExpiredHolds(now);
  // F20.11 §8.12: referrals past their return window are rewarded; stale ones expire.
  await referralTick(handlers, environment, now);
  // F20.6 §8.7: tier validity, grace and downgrades (idempotent, so every run rather than daily).
  const tiers = program.status === 'active' ? await tierDaily(environment, program, now) : 0;
  return { released, expired, warned, tiers };
}

/** §8.6 release_pending: due pending lots become available; debt is repaid from them first. */
async function releasePending(environment: Environment, program: Program, now: Date) {
  const due = await db
    .select({ id: schema.loyaltyPointsLot.id })
    .from(schema.loyaltyPointsLot)
    .where(
      and(
        eq(schema.loyaltyPointsLot.status, 'pending'),
        sql`${schema.loyaltyPointsLot.available_at} <= ${now}`,
      ),
    )
    .orderBy(schema.loyaltyPointsLot.available_at)
    .limit(BATCH);
  let count = 0;
  for (const { id } of due) {
    if (await db.transaction(() => releaseOne(environment, program, id))) count += 1;
  }
  return count;
}

async function releaseOne(environment: Environment, program: Program, lotId: string) {
  const [lot] = await db
    .select()
    .from(schema.loyaltyPointsLot)
    .where(
      and(eq(schema.loyaltyPointsLot.id, lotId), eq(schema.loyaltyPointsLot.status, 'pending')),
    )
    .for('update', { skipLocked: true })
    .limit(1);
  if (!lot?.available_at) return false;
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.id, lot.member_id))
    .for('update')
    .limit(1);
  if (!member) return false;
  const expiresAt = computeExpiry(program, lot.available_at);
  await db
    .update(schema.loyaltyPointsLot)
    .set({ status: 'available', expires_at: expiresAt, version: lot.version + 1 })
    .where(eq(schema.loyaltyPointsLot.id, lot.id));
  let current = await refreshMemberCaches(member.id);
  const repay = Math.min(member.points_debt, lot.points_remaining);
  if (repay > 0) {
    const settled = await debitPoints({
      program,
      memberId: member.id,
      points: repay,
      allowDebt: false,
      preferLotId: lot.id,
      entryType: 'debt_settlement',
      sourceType: 'system',
      reasonCode: 'debt_settlement',
      key: `debt:lot:${lot.id}`,
      actor: SYSTEM,
    });
    current = await refreshMemberCaches(member.id, {
      points_debt: settled.member.points_debt - repay,
    });
  }
  await emit(jobContext(environment), 'loyalty.points_available', member.id, {
    member_id: lmb(member.id),
    customer_id: cus(member.customer_id),
    lot_id: llt(lot.id),
    ledger_entry_id: lle(lot.ledger_entry_id),
    points: lot.points_remaining,
    expires_at: expiresAt ? expiresAt.toISOString() : null,
    order_id: lot.order_id ? encodePublicId('ord', lot.order_id) : null,
    balance_after: { available: current.balance_available, pending: current.balance_pending },
  });
  return true;
}

function balanceAfter(member: schema.LoyaltyMemberRow) {
  return {
    available: member.balance_available,
    pending: member.balance_pending,
    held: member.balance_held,
  };
}

/** §8.6 expire, fixed_lot: one `expire` entry per lot past its expiry. */
async function expireLots(environment: Environment, program: Program, now: Date) {
  const due = await db
    .select({ id: schema.loyaltyPointsLot.id })
    .from(schema.loyaltyPointsLot)
    .where(
      and(
        eq(schema.loyaltyPointsLot.status, 'available'),
        sql`${schema.loyaltyPointsLot.expires_at} < ${now}`,
        sql`${schema.loyaltyPointsLot.points_remaining} > 0`,
      ),
    )
    .orderBy(schema.loyaltyPointsLot.expires_at)
    .limit(BATCH);
  let count = 0;
  for (const { id } of due) {
    const done = await db.transaction(async () => {
      const [lot] = await db
        .select()
        .from(schema.loyaltyPointsLot)
        .where(
          and(eq(schema.loyaltyPointsLot.id, id), eq(schema.loyaltyPointsLot.status, 'available')),
        )
        .for('update', { skipLocked: true })
        .limit(1);
      if (!lot || lot.points_remaining === 0) return false;
      const movement = await debitPoints({
        program,
        memberId: lot.member_id,
        points: lot.points_remaining,
        allowDebt: false,
        preferLotId: lot.id,
        entryType: 'expire',
        sourceType: 'system',
        reasonCode: 'lot_expiry',
        key: `expire:lot:${lot.id}`,
        actor: SYSTEM,
      });
      if (!movement.created) return false;
      await emit(jobContext(environment), 'loyalty.points_expired', lot.member_id, {
        member_id: lmb(lot.member_id),
        customer_id: cus(movement.member.customer_id),
        points: lot.points_remaining,
        reason: 'lot_expiry',
        lot_ids: [llt(lot.id)],
        balance_after: balanceAfter(movement.member),
      });
      return true;
    });
    if (done) count += 1;
  }
  return count;
}

/** §8.6 expire, inactivity: the available balance of members inactive for `inactivity_months`. */
async function expireInactive(environment: Environment, program: Program, now: Date) {
  if (program.inactivity_months === null) return 0;
  const members = await db
    .select({ id: schema.loyaltyMember.id })
    .from(schema.loyaltyMember)
    .where(
      and(
        sql`${schema.loyaltyMember.balance_available} > 0`,
        sql`coalesce(${schema.loyaltyMember.last_activity_at}, ${schema.loyaltyMember.enrolled_at}) + make_interval(months => ${program.inactivity_months}) < ${now}`,
      ),
    )
    .limit(BATCH);
  let count = 0;
  for (const { id } of members) {
    const done = await db.transaction(async () => {
      const [member] = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.id, id))
        .for('update', { skipLocked: true })
        .limit(1);
      if (!member || member.balance_available <= 0) return false;
      const lots = await db
        .select({ id: schema.loyaltyPointsLot.id })
        .from(schema.loyaltyPointsLot)
        .where(
          and(
            eq(schema.loyaltyPointsLot.member_id, member.id),
            eq(schema.loyaltyPointsLot.status, 'available'),
            sql`${schema.loyaltyPointsLot.points_remaining} > 0`,
          ),
        );
      const since = (member.last_activity_at ?? member.enrolled_at).toISOString();
      const movement = await debitPoints({
        program,
        memberId: member.id,
        points: member.balance_available,
        allowDebt: false,
        entryType: 'expire',
        sourceType: 'system',
        reasonCode: 'inactivity',
        key: `expire:inactivity:${member.id}:${since}`,
        actor: SYSTEM,
      });
      if (!movement.created) return false;
      await emit(jobContext(environment), 'loyalty.points_expired', member.id, {
        member_id: lmb(member.id),
        customer_id: cus(member.customer_id),
        points: member.balance_available,
        reason: 'inactivity',
        lot_ids: lots.map((lot) => llt(lot.id)),
        balance_after: balanceAfter(movement.member),
      });
      return true;
    });
    if (done) count += 1;
  }
  return count;
}

/**
 * §8.6 expiry_warnings, BR-F20-56 (fixed_lot): one `loyalty.points_expiring` per member, expiry
 * date and offset, over the lots expiring that day; each lot remembers the offsets it was warned
 * for. With `inactivity` the whole available balance ends on one day (`warnInactive`).
 */
async function warnExpiring(environment: Environment, program: Program, now: Date) {
  if (program.expiry_policy === 'inactivity') return warnInactive(environment, program, now);
  if (program.expiry_policy !== 'fixed_lot') return 0;
  let warned = 0;
  for (const offset of [...program.expiry_warning_days].sort((a, b) => b - a)) {
    const target = day(new Date(now.getTime() + offset * DAY_MS));
    const groups = await db.execute<{ member_id: string; points: number; lot_ids: string[] }>(sql`
      select l.member_id, sum(l.points_remaining)::int as points, json_agg(l.id) as lot_ids
        from loyalty_points_lot l
       where l.status = 'available' and l.points_remaining > 0
         and (l.expires_at at time zone 'UTC')::date = ${target}::date
         and not (${offset} = any(l.expiry_warnings_sent))
       group by l.member_id
       limit ${BATCH}`);
    for (const group of groups.rows) {
      await db.transaction(async () => {
        await db
          .update(schema.loyaltyPointsLot)
          .set({
            expiry_warnings_sent: sql`array_append(${schema.loyaltyPointsLot.expiry_warnings_sent}, ${offset}::int)`,
          })
          .where(inArray(schema.loyaltyPointsLot.id, group.lot_ids));
        const [member] = await db
          .select()
          .from(schema.loyaltyMember)
          .where(eq(schema.loyaltyMember.id, group.member_id))
          .limit(1);
        if (!member || member.status !== 'active') return;
        await emitExpiring(environment, program, member, group.points, target, offset);
        warned += 1;
      });
    }
  }
  return warned;
}

async function emitExpiring(
  environment: Environment,
  program: Program,
  member: schema.LoyaltyMemberRow,
  points: number,
  expiresOn: string,
  daysBefore: number,
) {
  await emit(jobContext(environment), 'loyalty.points_expiring', member.id, {
    member_id: lmb(member.id),
    customer_id: cus(member.customer_id),
    points,
    expires_on: expiresOn,
    days_before: daysBefore,
    balance_available: member.balance_available,
    balance_value: {
      amount: (Number(program.liability_point_value_amount) * member.balance_available).toFixed(2),
      currency: program.liability_currency,
    },
  });
}

/**
 * BR-F20-56 with `inactivity`: a member whose last activity plus `inactivity_months` falls on the
 * warning day hears of the available balance. The member keeps the date it was warned about and
 * the offsets sent; activity moves the date, so the warnings start again.
 */
async function warnInactive(environment: Environment, program: Program, now: Date) {
  if (program.inactivity_months === null) return 0;
  const m = schema.loyaltyMember;
  let warned = 0;
  for (const offset of [...program.expiry_warning_days].sort((a, b) => b - a)) {
    const target = day(new Date(now.getTime() + offset * DAY_MS));
    const members = await db
      .update(m)
      .set({
        inactivity_warning_on: target,
        inactivity_warnings_sent: sql`case when ${m.inactivity_warning_on} = ${target}::date
          then array_append(${m.inactivity_warnings_sent}, ${offset}::smallint)
          else array[${offset}::smallint] end`,
      })
      .where(
        and(
          eq(m.status, 'active'),
          sql`${m.balance_available} > 0`,
          sql`((coalesce(${m.last_activity_at}, ${m.enrolled_at}) + make_interval(months => ${program.inactivity_months})) at time zone 'UTC')::date = ${target}::date`,
          sql`(${m.inactivity_warning_on} is distinct from ${target}::date or not (${offset}::smallint = any(${m.inactivity_warnings_sent})))`,
        ),
      )
      .returning();
    for (const member of members) {
      await emitExpiring(environment, program, member, member.balance_available, target, offset);
      warned += 1;
    }
  }
  return warned;
}
