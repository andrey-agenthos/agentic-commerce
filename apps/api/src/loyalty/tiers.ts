import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  loyaltyError,
  resolveList,
  type LoyaltyTier,
  type StorefrontLoyaltyTier,
  type loyaltyMemberSetTier,
  type loyaltyMemberTierHistory,
  type loyaltyTierArchive,
  type loyaltyTierCreate,
  type loyaltyTierGet,
  type loyaltyTierList,
  type loyaltyTierReevaluate,
  type loyaltyTierUpdate,
} from '@commerce/contracts';
import { and, asc, db, desc, eq, inArray, newId, schema, sql } from '@commerce/db';
import { diffFields, emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { imageAsset } from '../categories/rules.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { syncAssetUsages } from '../media/usages.js';
import { creditPoints, lle } from './points.js';
import type { LoyaltyDependencies } from './ports.js';
import { localized } from './texts.js';
import { syncTierFreeShipping } from './tier-shipping.js';

// F20 §5.3, §5.4, §8.7 tiers (slice F20.6, part 1): the tier ladder, the qualifying value of a
// member, the immediate upgrade after a credit (BR-F20-41), the daily validity, grace and
// downgrade pass (BR-F20-42), manual assignment with a lock (BR-F20-43) and re-evaluation after
// a ladder change (BR-F20-44). F19 segments, the F13 free shipping promotion and early access
// (F20.7) come later.

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type TierRow = schema.LoyaltyTierRow;
type Actor = { type: string; id: string | null };
type Direction = schema.LoyaltyTierDirection;
type Reason = schema.LoyaltyTierReason;

export const ltr = (id: string) => encodePublicId('ltr', id);
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const lth = (id: string) => encodePublicId('lth', id);
const SYSTEM: Actor = { type: 'system', id: null };
const MAX_TIERS = 20;
/** Ranks are re-assigned through this range so the unique rank index never sees a clash. */
const TEMP_RANK = 21;
const BATCH = 200;
const SINGLE_PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

const day = (value: Date) => value.toISOString().slice(0, 10);
const addMonths = (value: Date, months: number) => {
  const next = new Date(value);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next;
};
const addDays = (value: Date, days: number) => new Date(value.getTime() + days * 86_400_000);
const num = (value: string | null) => (value === null ? null : Number(value));
const decimal = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '');

type Benefits = {
  free_shipping?: { enabled: boolean };
  early_access?: { enabled: boolean; hours_before: number };
  birthday_gift?: { enabled: boolean; points: number };
  signup_bonus_on_reach?: { points: number };
  custom_perks?: { title: string; description?: string | null }[];
};

export function presentTier(row: TierRow, memberCount: number): LoyaltyTier {
  return {
    id: ltr(row.id),
    name: row.name,
    description: row.description,
    rank: row.rank,
    threshold_value: decimal(Number(row.threshold_value)),
    retention_threshold_value:
      row.retention_threshold_value === null
        ? null
        : decimal(Number(row.retention_threshold_value)),
    is_invite_only: row.is_invite_only,
    earn_multiplier: row.earn_multiplier,
    benefits: row.benefits,
    color_hex: row.color_hex,
    icon_asset_id: row.icon_asset_id ? encodePublicId('ast', row.icon_asset_id) : null,
    free_shipping_promotion_id: row.free_shipping_promotion_id
      ? encodePublicId('prm', row.free_shipping_promotion_id)
      : null,
    status: row.status,
    member_count: memberCount,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** A tier as the shop shows it: public benefits only. */
export function storefrontTier(row: TierRow): StorefrontLoyaltyTier {
  const benefits = row.benefits as Benefits;
  return {
    id: ltr(row.id),
    name: row.name,
    description: row.description,
    rank: row.rank,
    threshold_value: decimal(Number(row.threshold_value)),
    earn_multiplier: row.earn_multiplier,
    color_hex: row.color_hex,
    icon_asset_id: row.icon_asset_id ? encodePublicId('ast', row.icon_asset_id) : null,
    is_invite_only: row.is_invite_only,
    benefits: {
      free_shipping: benefits.free_shipping?.enabled === true,
      early_access_hours: benefits.early_access?.enabled
        ? benefits.early_access.hours_before
        : null,
      birthday_points: benefits.birthday_gift?.enabled ? benefits.birthday_gift.points : null,
      custom_perks: (benefits.custom_perks ?? []).map((perk) => ({
        title: perk.title,
        description: perk.description ?? null,
      })),
    },
  };
}

const tierRef = (row: TierRow) => ({ id: ltr(row.id), name: row.name, rank: row.rank });

/** The active ladder of a program, lowest rank first. */
export async function activeTiers(programId: string): Promise<TierRow[]> {
  return db
    .select()
    .from(schema.loyaltyTier)
    .where(
      and(eq(schema.loyaltyTier.program_id, programId), eq(schema.loyaltyTier.status, 'active')),
    )
    .orderBy(asc(schema.loyaltyTier.rank));
}

/** BR-F20-41: the highest tier a value qualifies for; invite-only tiers never qualify. */
export function bestTier(tiers: TierRow[], value: number): TierRow | undefined {
  let best: TierRow | undefined;
  for (const tier of tiers) {
    if (tier.is_invite_only) continue;
    if (Number(tier.threshold_value) <= value && (!best || tier.rank > best.rank)) best = tier;
  }
  return best;
}

/** §8.7 qualification window of the program at `asOf`. */
export function periodOf(program: ProgramRow, asOf: Date): { start: Date | null; end: Date } {
  if (program.tier_period === 'lifetime') return { start: null, end: asOf };
  if (program.tier_period === 'calendar_year') {
    return { start: new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1)), end: asOf };
  }
  return { start: addMonths(asOf, -12), end: asOf };
}

/** BR-F20-41 validity of a tier reached at `at`. */
export function validUntilOf(program: ProgramRow, at: Date): string | null {
  if (program.tier_period === 'lifetime') return null;
  if (program.tier_period === 'calendar_year') return `${at.getUTCFullYear() + 1}-12-31`;
  return day(addMonths(at, program.tier_retention_months));
}

/**
 * BR-F20-40 qualifying value of a member in the program's window: `points` from the earn
 * entries net of their reversals (adjustments and imports with `tier_count_adjustments`),
 * `orders` the orders whose purchase points are not fully reversed, `spend` the earn basis of
 * those orders in `tier_spend_currency`, net of the reversed share. Pending points count.
 */
export async function qualifyingValue(
  program: ProgramRow,
  memberId: string,
  asOf: Date,
): Promise<number> {
  const { start } = periodOf(program, asOf);
  // Only the start bounds the window: no entry lies ahead of `asOf`, and a credit written in the
  // same instant as `asOf` must count.
  const inPeriod = start ? sql`l.occurred_at >= ${start}` : sql`true`;
  if (program.tier_metric === 'points') {
    const types = program.tier_count_adjustments
      ? sql`('earn', 'earn_reversal', 'adjust', 'import')`
      : sql`('earn', 'earn_reversal')`;
    const result = await db.execute<{ value: string | null }>(sql`
      select coalesce(sum(l.points), 0)::text as value from loyalty_points_ledger l
      where l.member_id = ${memberId} and l.entry_type in ${types} and ${inPeriod}
        and coalesce(l.rule_type, '') <> 'tier_bonus'`);
    return Math.max(0, Number(result.rows[0]?.value ?? 0));
  }
  // Purchase earn entries of the window and what was reversed of each (BR-F20-40 orders/spend).
  const result = await db.execute<{
    order_id: string;
    earned: number;
    reversed: number;
    basis: string | null;
    currency: string | null;
  }>(sql`
    select l.order_id, l.points as earned,
      coalesce((select -sum(r.points) from loyalty_points_ledger r
        where r.related_entry_id = l.id and r.entry_type = 'earn_reversal'), 0)::int as reversed,
      l.breakdown->>'basis_total' as basis, l.breakdown->>'currency' as currency
    from loyalty_points_ledger l
    where l.member_id = ${memberId} and l.entry_type = 'earn' and l.source_type = 'order'
      and l.idempotency_key like 'earn:order:%:purchase' and ${inPeriod}`);
  let value = 0;
  for (const row of result.rows) {
    const kept = row.earned > 0 ? Math.max(0, row.earned - row.reversed) / row.earned : 0;
    if (program.tier_metric === 'orders') {
      if (kept > 0) value += 1;
    } else if (row.currency === program.tier_spend_currency?.trim() && row.basis !== null) {
      value += Number(row.basis) * kept;
    }
  }
  return Math.round(value * 10_000) / 10_000;
}

/** §8.7 `change_tier`: history row, member fields, event and the reach bonus of an upgrade. */
export async function changeTier(
  context: OperationContext,
  program: ProgramRow,
  member: MemberRow,
  from: TierRow | undefined,
  to: TierRow,
  change: {
    direction: Direction;
    reason: Reason;
    value: number;
    at: Date;
    lockedUntil?: string | null;
    note?: string | null;
    actor?: Actor;
  },
): Promise<MemberRow> {
  const actor = change.actor ?? SYSTEM;
  const period = periodOf(program, change.at);
  const validUntil =
    change.lockedUntil ??
    (change.direction === 'downgrade' ? null : validUntilOf(program, change.at));
  await db.insert(schema.loyaltyTierHistory).values({
    id: newId(),
    environment_id: member.environment_id,
    member_id: member.id,
    from_tier_id: from?.id ?? null,
    to_tier_id: to.id,
    direction: change.direction,
    reason: change.reason,
    qualifying_value: String(change.value),
    period_start: period.start ? day(period.start) : null,
    period_end: day(period.end),
    locked_until: change.lockedUntil ?? null,
    note: change.note ?? null,
    actor_type: actor.type as schema.LoyaltyTierHistoryRow['actor_type'],
    actor_id: actor.id,
    occurred_at: change.at,
  });
  const [updated] = await db
    .update(schema.loyaltyMember)
    .set({
      tier_id: to.id,
      tier_achieved_at: change.at,
      // A downgrade keeps the lower tier for a new validity period from today.
      tier_valid_until: validUntil ?? validUntilOf(program, change.at),
      tier_grace_until: null,
      ...(change.lockedUntil === undefined ? {} : { tier_locked_until: change.lockedUntil }),
      tier_qualifying_value: String(change.value),
      tier_qualifying_period_start: period.start ? day(period.start) : null,
      version: sql`${schema.loyaltyMember.version} + 1`,
    })
    .where(eq(schema.loyaltyMember.id, member.id))
    .returning();
  if (!updated) throw loyaltyError('LOYALTY_NOT_MEMBER');
  const benefits = to.benefits as Benefits;
  await emit(context, 'loyalty.tier_changed', member.id, {
    member_id: lmb(member.id),
    customer_id: cus(member.customer_id),
    old_tier: from ? tierRef(from) : null,
    new_tier: tierRef(to),
    direction: change.direction,
    reason: change.reason,
    qualifying_value: decimal(change.value),
    metric: program.tier_metric,
    period_end: day(period.end),
    valid_until: updated.tier_valid_until,
    benefits: {
      earn_multiplier: to.earn_multiplier,
      free_shipping: benefits.free_shipping?.enabled === true,
      early_access_hours: benefits.early_access?.enabled
        ? benefits.early_access.hours_before
        : null,
      custom_perks: (benefits.custom_perks ?? []).map((perk) => perk.title),
    },
  });
  const bonus = benefits.signup_bonus_on_reach?.points ?? 0;
  if (change.direction === 'upgrade' && bonus > 0 && program.status === 'active') {
    const movement = await creditPoints({
      program,
      memberId: member.id,
      points: bonus,
      status: 'available',
      availableAt: null,
      entryType: 'earn',
      sourceType: 'system',
      sourceId: to.id,
      ruleType: 'tier_bonus',
      key: `tier_bonus:${member.id}:${to.id}`,
      actor: SYSTEM,
    });
    if (movement.created) {
      await emit(context, 'loyalty.points_earned', member.id, {
        member_id: lmb(member.id),
        customer_id: cus(member.customer_id),
        ledger_entry_id: lle(movement.entry.id),
        points: bonus,
        status: 'available',
        earn_rule_id: null,
        rule_type: 'tier_bonus',
        source_type: 'system',
        source_id: ltr(to.id),
        order_id: null,
        available_at: null,
        expires_at: null,
        breakdown_summary: null,
        balance_after: {
          available: movement.member.balance_available,
          pending: movement.member.balance_pending,
        },
      });
      return movement.member;
    }
  }
  return updated;
}

/**
 * BR-F20-41 incremental upgrade: refreshes the member's qualifying value and moves them up when
 * it reaches a higher tier; a member without a tier gets the tier it qualifies for (`initial`).
 * Never downgrades. Answers whether the tier changed.
 */
export async function evaluateUpgrade(
  context: OperationContext,
  program: ProgramRow,
  memberId: string,
  at: Date,
  reason: Reason = 'qualification',
  tiers?: TierRow[],
): Promise<boolean> {
  const ladder = tiers ?? (await activeTiers(program.id));
  if (ladder.length === 0) return false;
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.id, memberId))
    .for('update')
    .limit(1);
  if (member?.status !== 'active') return false;
  const value = await qualifyingValue(program, member.id, at);
  const current = ladder.find((tier) => tier.id === member.tier_id);
  const best = bestTier(ladder, value);
  if (best && (!current || best.rank > current.rank)) {
    await changeTier(context, program, member, current, best, {
      direction: current ? 'upgrade' : 'initial',
      reason,
      value,
      at,
    });
    return true;
  }
  if (!current && !best) return false;
  await db
    .update(schema.loyaltyMember)
    .set({ tier_qualifying_value: String(value) })
    .where(eq(schema.loyaltyMember.id, member.id));
  return false;
}

/** After an earn credit outside a request (jobs): the upgrade check of the member. */
export async function upgradeAfterCredit(
  environment: Environment,
  program: ProgramRow,
  memberId: string,
  at: Date,
): Promise<void> {
  await evaluateUpgrade(jobContext(environment), program, memberId, at);
}

/**
 * §8.7 daily pass (BR-F20-42, BR-F20-43): members past their tier validity or grace, not locked.
 * A member who still holds the keep threshold gets a new validity; otherwise grace starts, and
 * after grace the member is downgraded per `tier_downgrade_mode`. Answers the members changed.
 */
export async function tierDaily(
  environment: Environment,
  program: ProgramRow,
  now: Date,
): Promise<number> {
  const tiers = await activeTiers(program.id);
  if (tiers.length === 0) return 0;
  const today = day(now);
  const context = jobContext(environment);
  let changed = 0;
  // Members without a tier (enrolled after the ladder existed) get theirs first.
  const untiered = await db
    .select({ id: schema.loyaltyMember.id })
    .from(schema.loyaltyMember)
    .where(
      and(
        eq(schema.loyaltyMember.program_id, program.id),
        eq(schema.loyaltyMember.status, 'active'),
        sql`${schema.loyaltyMember.tier_id} is null`,
      ),
    )
    .limit(BATCH);
  for (const { id } of untiered) {
    if (
      await db.transaction(() => evaluateUpgrade(context, program, id, now, 'qualification', tiers))
    ) {
      changed += 1;
    }
  }
  const due = await db
    .select({ id: schema.loyaltyMember.id })
    .from(schema.loyaltyMember)
    .where(
      and(
        eq(schema.loyaltyMember.program_id, program.id),
        eq(schema.loyaltyMember.status, 'active'),
        sql`${schema.loyaltyMember.tier_id} is not null`,
        sql`(${schema.loyaltyMember.tier_locked_until} is null or ${schema.loyaltyMember.tier_locked_until} < ${today})`,
        sql`((${schema.loyaltyMember.tier_valid_until} < ${today} and ${schema.loyaltyMember.tier_grace_until} is null)
          or ${schema.loyaltyMember.tier_grace_until} < ${today})`,
      ),
    )
    .limit(BATCH);
  for (const { id } of due) {
    const done = await db.transaction(async () => {
      const [member] = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.id, id))
        .for('update')
        .limit(1);
      if (!member) return false;
      const current = tiers.find((tier) => tier.id === member.tier_id);
      if (!current) return false;
      const value = await qualifyingValue(program, member.id, now);
      const keep = Number(current.retention_threshold_value ?? current.threshold_value);
      const best = bestTier(tiers, value);
      if (value >= keep || (best && best.rank >= current.rank)) {
        if (best && best.rank > current.rank) {
          await changeTier(context, program, member, current, best, {
            direction: 'upgrade',
            reason: 'qualification',
            value,
            at: now,
          });
        } else {
          await db
            .update(schema.loyaltyMember)
            .set({
              tier_valid_until: validUntilOf(program, now),
              tier_grace_until: null,
              tier_qualifying_value: String(value),
            })
            .where(eq(schema.loyaltyMember.id, member.id));
        }
        return true;
      }
      if (program.tier_downgrade_mode === 'never') {
        await db
          .update(schema.loyaltyMember)
          .set({
            tier_valid_until: validUntilOf(program, now),
            tier_qualifying_value: String(value),
          })
          .where(eq(schema.loyaltyMember.id, member.id));
        return false;
      }
      if (member.tier_grace_until === null && program.tier_grace_days > 0) {
        const graceUntil = day(addDays(now, program.tier_grace_days));
        await db
          .update(schema.loyaltyMember)
          .set({ tier_grace_until: graceUntil, tier_qualifying_value: String(value) })
          .where(eq(schema.loyaltyMember.id, member.id));
        await emit(context, 'loyalty.tier_grace_started', member.id, {
          member_id: lmb(member.id),
          customer_id: cus(member.customer_id),
          tier: tierRef(current),
          grace_until: graceUntil,
          qualifying_value: decimal(value),
          required_value: decimal(keep),
        });
        return true;
      }
      const lower = tiers.filter((tier) => tier.rank < current.rank && !tier.is_invite_only);
      const target =
        program.tier_downgrade_mode === 'one_level'
          ? lower[lower.length - 1]
          : (bestTier(lower, value) ?? lower[0]);
      if (!target) return false;
      await changeTier(context, program, member, current, target, {
        direction: 'downgrade',
        reason: 'grace_expired',
        value,
        at: now,
      });
      return true;
    });
    if (done) changed += 1;
  }
  return changed;
}

/** BR-F20-44 re-evaluation of every active member (upgrades and initial tiers only). */
async function reevaluateAll(
  context: OperationContext,
  program: ProgramRow,
  at: Date,
): Promise<{ evaluated: number; upgraded: number }> {
  const tiers = await activeTiers(program.id);
  let evaluated = 0;
  let upgraded = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db
      .select({ id: schema.loyaltyMember.id })
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.status, 'active'),
          sql`${schema.loyaltyMember.id} > ${after}`,
        ),
      )
      .orderBy(asc(schema.loyaltyMember.id))
      .limit(BATCH);
    for (const { id } of page) {
      evaluated += 1;
      if (await evaluateUpgrade(context, program, id, at, 'program_change', tiers)) upgraded += 1;
    }
    const last = page[page.length - 1];
    if (!last || page.length < BATCH) break;
    after = last.id;
  }
  return { evaluated, upgraded };
}

type TierFields = Partial<
  Pick<
    TierRow,
    | 'name'
    | 'description'
    | 'threshold_value'
    | 'retention_threshold_value'
    | 'is_invite_only'
    | 'earn_multiplier'
    | 'benefits'
    | 'color_hex'
    | 'icon_asset_id'
  >
>;

const tierEventData = (row: TierRow) => ({
  id: ltr(row.id),
  name: row.name,
  rank: row.rank,
  threshold_value: decimal(Number(row.threshold_value)),
  status: row.status,
});

export function tierHandlers(deps: LoyaltyDependencies, handlers: OperationHandlers) {
  async function programOf(environmentId: string, lock = false): Promise<ProgramRow> {
    const query = db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.environment_id, environmentId))
      .limit(1);
    const [program] = await (lock ? query.for('update') : query);
    if (!program) throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    return program;
  }

  async function findTier(id: string, lock = false): Promise<TierRow> {
    const raw = decodePublicId('ltr', id);
    if (!raw) throw notFound('id');
    const query = db
      .select()
      .from(schema.loyaltyTier)
      .where(eq(schema.loyaltyTier.id, raw))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function memberCounts(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ tier_id: schema.loyaltyMember.tier_id, n: sql<number>`count(*)::int` })
      .from(schema.loyaltyMember)
      .where(
        and(inArray(schema.loyaltyMember.tier_id, ids), eq(schema.loyaltyMember.status, 'active')),
      )
      .groupBy(schema.loyaltyMember.tier_id);
    return new Map(rows.map((row) => [row.tier_id ?? '', row.n]));
  }

  /**
   * §5.3 ladder rules on the active tiers after a change: at most 20, exactly one base tier
   * (threshold 0), unique thresholds, retention ≤ threshold. Ranks follow the thresholds.
   */
  function checkLadder(
    ladder: Pick<TierRow, 'id' | 'threshold_value' | 'retention_threshold_value'>[],
  ) {
    const fail = (field: string, reason: string) => {
      throw loyaltyError('LOYALTY_TIER_INVALID', field, { reason });
    };
    if (ladder.length > MAX_TIERS) fail('threshold_value', 'too_many_tiers');
    const thresholds = ladder.map((tier) => Number(tier.threshold_value));
    if (!thresholds.includes(0)) fail('threshold_value', 'base_tier_missing');
    if (new Set(thresholds).size !== thresholds.length) fail('threshold_value', 'duplicate');
    for (const tier of ladder) {
      const keep = num(tier.retention_threshold_value);
      if (keep !== null && keep > Number(tier.threshold_value)) {
        fail('retention_threshold_value', 'above_threshold');
      }
    }
  }

  /** Re-ranks the active tiers by threshold (through the temporary range, see TEMP_RANK). */
  async function rerank(programId: string): Promise<void> {
    const ladder = await db
      .select()
      .from(schema.loyaltyTier)
      .where(
        and(eq(schema.loyaltyTier.program_id, programId), eq(schema.loyaltyTier.status, 'active')),
      )
      .orderBy(asc(sql`${schema.loyaltyTier.threshold_value}::numeric`));
    const moves = ladder
      .map((tier, index) => ({ tier, rank: index }))
      .filter((move) => move.tier.rank !== move.rank);
    for (const [index, move] of moves.entries()) {
      await db
        .update(schema.loyaltyTier)
        .set({ rank: TEMP_RANK + index })
        .where(eq(schema.loyaltyTier.id, move.tier.id));
    }
    for (const move of moves) {
      await db
        .update(schema.loyaltyTier)
        .set({ rank: move.rank })
        .where(eq(schema.loyaltyTier.id, move.tier.id));
    }
  }

  /** BR-F20-46: the tier's F13 free shipping promotion follows its benefit and status. */
  async function syncShipping(context: OperationContext, row: TierRow): Promise<TierRow> {
    const promotionId = await syncTierFreeShipping(
      { handlers, channels: deps.channels },
      context,
      environmentOf(context).id,
      row,
    );
    if (promotionId === row.free_shipping_promotion_id) return row;
    const [updated] = await db
      .update(schema.loyaltyTier)
      .set({ free_shipping_promotion_id: promotionId })
      .where(eq(schema.loyaltyTier.id, row.id))
      .returning();
    return updated ?? row;
  }

  /** F09 §8.9: the usage of the tier's icon in the media library. */
  async function syncIcon(row: TierRow): Promise<void> {
    await syncAssetUsages({
      entityType: 'loyalty_tier',
      entityId: row.id,
      field: 'icon',
      refs: row.icon_asset_id ? [{ assetId: row.icon_asset_id }] : [],
    });
  }

  const by = (context: OperationContext) => ({
    type: context.principal.actor.type as TierRow['updated_by_type'],
    id: context.principal.actor.id,
  });

  async function present(row: TierRow) {
    return presentTier(row, (await memberCounts([row.id])).get(row.id) ?? 0);
  }

  return {
    tierList: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      const status = input.status ?? 'active';
      resolveList(input, {
        sortable: ['rank'],
        defaultSort: [{ field: 'rank', direction: 'asc' }],
      });
      const rows = await db
        .select()
        .from(schema.loyaltyTier)
        .where(
          and(eq(schema.loyaltyTier.program_id, program.id), eq(schema.loyaltyTier.status, status)),
        )
        .orderBy(asc(schema.loyaltyTier.rank), desc(schema.loyaltyTier.updated_at));
      const counts = await memberCounts(rows.map((row) => row.id));
      return {
        items: rows.map((row) => presentTier(row, counts.get(row.id) ?? 0)),
        page_info: SINGLE_PAGE,
      };
    }) satisfies OperationHandler<typeof loyaltyTierList>,

    tierGet: (async (input) => present(await findTier(input.id))) satisfies OperationHandler<
      typeof loyaltyTierGet
    >,

    tierCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id, true);
      if (program.status === 'archived') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const ladder = await activeTiers(program.id);
      const values = {
        name: input.name,
        description: input.description ?? null,
        threshold_value: input.threshold_value,
        retention_threshold_value: input.retention_threshold_value ?? null,
        is_invite_only: input.is_invite_only ?? false,
        earn_multiplier: input.earn_multiplier ?? '1.000',
        benefits: (input.benefits ?? {}) as Record<string, unknown>,
        color_hex: input.color_hex ?? null,
        icon_asset_id: (await imageAsset(input.icon_asset_id, 'icon_asset_id')) ?? null,
      };
      if (Number(values.earn_multiplier) < 1 || Number(values.earn_multiplier) > 10) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'earn_multiplier', { reason: 'out_of_range' });
      }
      const id = newId();
      checkLadder([...ladder, { id, ...values }]);
      if (ladder.some((tier) => tier.name.toLowerCase() === values.name.toLowerCase())) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'name', { reason: 'duplicate' });
      }
      await db.insert(schema.loyaltyTier).values({
        id,
        program_id: program.id,
        ...values,
        rank: TEMP_RANK + MAX_TIERS - 1,
        created_by_type: by(context).type,
        created_by_id: by(context).id,
        updated_by_type: by(context).type,
        updated_by_id: by(context).id,
      });
      await rerank(program.id);
      const row = await syncShipping(context, await findTier(ltr(id)));
      await syncIcon(row);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_tier.create',
        action: 'create',
        resource: { type: 'loyalty_tier', id },
        after: row,
      });
      await emit(context, 'loyalty.tier.created', id, tierEventData(row));
      await reevaluateAll(context, program, new Date());
      return present(row);
    }) satisfies OperationHandler<typeof loyaltyTierCreate>,

    tierUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id, true);
      const before = await findTier(input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      if (before.status === 'archived') {
        throw new ApiError({ code: 'STATE_TRANSITION', field: 'id' });
      }
      const changes: TierFields = {};
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined || key === 'id' || key === 'expected_version') continue;
        (changes as Record<string, unknown>)[key] = value;
      }
      if (input.icon_asset_id !== undefined) {
        changes.icon_asset_id = (await imageAsset(input.icon_asset_id, 'icon_asset_id')) ?? null;
      }
      if (Object.keys(changes).length === 0) return present(before);
      const merged = { ...before, ...changes };
      if (Number(merged.earn_multiplier) < 1 || Number(merged.earn_multiplier) > 10) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'earn_multiplier', { reason: 'out_of_range' });
      }
      const ladder = await activeTiers(program.id);
      if (before.rank === 0 && Number(merged.threshold_value) !== 0) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'threshold_value', { reason: 'base_tier' });
      }
      checkLadder(ladder.map((tier) => (tier.id === before.id ? merged : tier)));
      if (
        ladder.some(
          (tier) => tier.id !== before.id && tier.name.toLowerCase() === merged.name.toLowerCase(),
        )
      ) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'name', { reason: 'duplicate' });
      }
      await db
        .update(schema.loyaltyTier)
        .set({
          ...changes,
          version: before.version + 1,
          updated_by_type: by(context).type,
          updated_by_id: by(context).id,
        })
        .where(eq(schema.loyaltyTier.id, before.id));
      const ladderChanged = 'threshold_value' in changes || 'is_invite_only' in changes;
      if (ladderChanged) await rerank(program.id);
      let row = await findTier(input.id);
      if ('benefits' in changes || 'name' in changes) row = await syncShipping(context, row);
      if ('icon_asset_id' in changes) await syncIcon(row);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_tier.update',
        action: 'update',
        resource: { type: 'loyalty_tier', id: row.id },
        before,
        after: row,
      });
      await emit(
        context,
        'loyalty.tier.updated',
        row.id,
        tierEventData(row),
        diffFields(before, row, Object.keys(changes)),
      );
      if (ladderChanged) await reevaluateAll(context, program, new Date());
      return present(row);
    }) satisfies OperationHandler<typeof loyaltyTierUpdate>,

    tierArchive: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id, true);
      const before = await findTier(input.id, true);
      if (before.status === 'archived') return present(before);
      const ladder = await activeTiers(program.id);
      const others = ladder.filter((tier) => tier.id !== before.id);
      if (before.rank === 0 && others.length > 0) {
        throw new ApiError({ code: 'DEPENDENCY', field: 'id', details: { reason: 'base_tier' } });
      }
      let target: TierRow | undefined;
      if (input.move_members_to_tier_id) {
        target = others.find((tier) => ltr(tier.id) === input.move_members_to_tier_id);
        if (!target) {
          throw loyaltyError('LOYALTY_TIER_INVALID', 'move_members_to_tier_id', {
            reason: 'not_active',
          });
        }
      } else {
        target = [...others].reverse().find((tier) => tier.rank < before.rank) ?? others[0];
      }
      const [row] = await db
        .update(schema.loyaltyTier)
        .set({
          status: 'archived',
          version: before.version + 1,
          updated_by_type: by(context).type,
          updated_by_id: by(context).id,
        })
        .where(eq(schema.loyaltyTier.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      await rerank(program.id);
      await syncShipping(context, row);
      const now = new Date();
      const members = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.tier_id, before.id));
      for (const member of members) {
        if (!target) {
          await db
            .update(schema.loyaltyMember)
            .set({ tier_id: null, tier_valid_until: null, tier_grace_until: null })
            .where(eq(schema.loyaltyMember.id, member.id));
          continue;
        }
        const value = await qualifyingValue(program, member.id, now);
        await changeTier(context, program, member, before, target, {
          direction: 'lateral',
          reason: 'program_change',
          value,
          at: now,
          lockedUntil: member.tier_locked_until,
          actor: { type: context.principal.actor.type, id: context.principal.actor.id },
        });
      }
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_tier.archive',
        action: 'update',
        resource: { type: 'loyalty_tier', id: row.id },
        before,
        after: row,
      });
      await emit(context, 'loyalty.tier.archived', row.id, tierEventData(row));
      return presentTier(row, 0);
    }) satisfies OperationHandler<typeof loyaltyTierArchive>,

    tierReevaluate: (async (_input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      return reevaluateAll(context, program, new Date());
    }) satisfies OperationHandler<typeof loyaltyTierReevaluate>,

    tierHistory: (async (input, context) => {
      environmentOf(context);
      const memberId = decodePublicId('lmb', input.member_id);
      if (!memberId) throw notFound('member_id');
      const resolved = resolveList(input, {
        sortable: ['occurred_at'],
        defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
      });
      const rows = await db
        .select()
        .from(schema.loyaltyTierHistory)
        .where(eq(schema.loyaltyTierHistory.member_id, memberId))
        .orderBy(desc(schema.loyaltyTierHistory.occurred_at))
        .limit(resolved.first);
      const ids = [
        ...new Set(
          rows.flatMap((row) => [row.to_tier_id, ...(row.from_tier_id ? [row.from_tier_id] : [])]),
        ),
      ];
      const tiers =
        ids.length === 0
          ? []
          : await db.select().from(schema.loyaltyTier).where(inArray(schema.loyaltyTier.id, ids));
      const byId = new Map(tiers.map((tier) => [tier.id, tier]));
      return {
        items: rows.flatMap((row) => {
          const to = byId.get(row.to_tier_id);
          if (!to) return [];
          const from = row.from_tier_id ? byId.get(row.from_tier_id) : undefined;
          return [
            {
              id: lth(row.id),
              from_tier: from ? tierRef(from) : null,
              to_tier: tierRef(to),
              direction: row.direction,
              reason: row.reason,
              qualifying_value:
                row.qualifying_value === null ? null : decimal(Number(row.qualifying_value)),
              locked_until: row.locked_until,
              note: row.note,
              occurred_at: row.occurred_at.toISOString(),
            },
          ];
        }),
        page_info: SINGLE_PAGE,
      };
    }) satisfies OperationHandler<typeof loyaltyMemberTierHistory>,

    /** BR-F20-43; the caller presents the member (loyalty.handlers.ts). */
    async setTier(
      input: Parameters<OperationHandler<typeof loyaltyMemberSetTier>>[0],
      context: OperationContext,
    ): Promise<MemberRow> {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      const memberId = decodePublicId('lmb', input.id);
      if (!memberId) throw notFound('id');
      const [member] = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.id, memberId))
        .for('update')
        .limit(1);
      if (!member) throw notFound('id');
      if (member.status !== 'active') throw new ApiError({ code: 'STATE_TRANSITION', field: 'id' });
      const tier = await findTier(input.tier_id).catch(() => {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'tier_id', { reason: 'not_found' });
      });
      if (tier.status !== 'active' || tier.program_id !== program.id) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'tier_id', { reason: 'not_active' });
      }
      const now = new Date();
      if (input.locked_until < day(now) || input.locked_until > day(addMonths(now, 36))) {
        throw loyaltyError('LOYALTY_TIER_INVALID', 'locked_until', { reason: 'out_of_range' });
      }
      const ladder = await activeTiers(program.id);
      const current = ladder.find((row) => row.id === member.tier_id);
      const direction: Direction = !current
        ? 'initial'
        : tier.rank > current.rank
          ? 'upgrade'
          : tier.rank < current.rank
            ? 'downgrade'
            : 'lateral';
      const before = member;
      const updated = await changeTier(context, program, member, current, tier, {
        direction,
        reason: 'manual',
        value: await qualifyingValue(program, member.id, now),
        at: now,
        lockedUntil: input.locked_until,
        note: input.note ?? null,
        actor: { type: context.principal.actor.type, id: context.principal.actor.id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_member.set_tier',
        action: 'update',
        resource: { type: 'loyalty_member', id: member.id },
        before,
        after: updated,
      });
      return updated;
    },
  };
}

/** The member's tier and the next one for the storefront summary (§9.6). */
export async function tierSummary(
  program: ProgramRow,
  member: MemberRow,
  locale: string | undefined,
) {
  const tiers = await localized('tier', await activeTiers(program.id), locale);
  const current = tiers.find((tier) => tier.id === member.tier_id);
  const value = Number(member.tier_qualifying_value);
  const next = tiers.find(
    (tier) =>
      !tier.is_invite_only &&
      tier.rank > (current?.rank ?? -1) &&
      Number(tier.threshold_value) > value,
  );
  const from = current ? Number(current.threshold_value) : 0;
  return {
    tier: current
      ? {
          ...storefrontTier(current),
          achieved_at: member.tier_achieved_at ? member.tier_achieved_at.toISOString() : null,
          valid_until: member.tier_valid_until,
          grace_until: member.tier_grace_until,
          qualifying_value: decimal(value),
          metric: program.tier_metric,
        }
      : null,
    next_tier: next
      ? {
          tier: storefrontTier(next),
          remaining_value: decimal(Math.max(0, Number(next.threshold_value) - value)),
          progress_percent: Math.max(
            0,
            Math.min(
              100,
              Math.floor(((value - from) / Math.max(1, Number(next.threshold_value) - from)) * 100),
            ),
          ),
        }
      : null,
  };
}

/** BR-F20-41 / §8.2: the earn multiplier of a member's tier (1 without a tier). */
export async function tierOfMember(member: MemberRow): Promise<TierRow | undefined> {
  if (!member.tier_id) return undefined;
  const [tier] = await db
    .select()
    .from(schema.loyaltyTier)
    .where(and(eq(schema.loyaltyTier.id, member.tier_id), eq(schema.loyaltyTier.status, 'active')))
    .limit(1);
  return tier;
}
