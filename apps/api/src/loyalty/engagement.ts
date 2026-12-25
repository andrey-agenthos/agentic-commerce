import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, asc, db, eq, isNull, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { ler } from './earn-rules.js';
import { countAward } from './order-earn.js';
import { creditPoints, debitPoints, lle } from './points.js';
import { evaluateUpgrade } from './tiers.js';

// F20.4 non-purchase earning (part 1): the `signup` rule and review rules. BR-F20-15: once per member lifetime
// (ledger key `earn:signup:{member}`); only members who joined while the rule was live earn it, so
// a new rule does not pay out to everyone already enrolled. The points job awards them.

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type Program = schema.LoyaltyProgramRow;
type RuleRow = schema.LoyaltyEarnRuleRow;

const BATCH = 500;
const SYSTEM = { type: 'system', id: null } as const;
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);

/** The live signup rule with the lowest priority value, if any. */
async function signupRule(program: Program, now: Date): Promise<RuleRow | undefined> {
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, program.id),
        eq(schema.loyaltyEarnRule.rule_type, 'signup'),
        eq(schema.loyaltyEarnRule.is_active, true),
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority), asc(schema.loyaltyEarnRule.created_at));
  return rules.find(
    (rule) =>
      rule.points_fixed !== null &&
      (rule.starts_at === null || rule.starts_at <= now) &&
      (rule.ends_at === null || rule.ends_at > now) &&
      (rule.budget_points_total === null || rule.awarded_points_total < rule.budget_points_total),
  );
}

/** Awards the signup bonus to active members who joined while the rule was live. */
export async function awardSignups(
  environment: Environment,
  program: Program,
  now: Date,
): Promise<number> {
  if (program.status !== 'active') return 0;
  const rule = await signupRule(program, now);
  if (!rule) return 0;
  const since =
    rule.starts_at && rule.starts_at > rule.created_at ? rule.starts_at : rule.created_at;
  const due = await db.execute<{ id: string }>(sql`
    select m.id from loyalty_member m
     where m.program_id = ${program.id} and m.status = 'active' and m.enrolled_at >= ${since}
       and not exists (select 1 from loyalty_points_ledger l
                        where l.idempotency_key = 'earn:signup:' || m.id::text)
     order by m.enrolled_at limit ${BATCH}`);
  let awarded = 0;
  for (const { id } of due.rows) {
    const done = await db.transaction(async () => {
      const [member] = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.id, id))
        .limit(1);
      if (!member) return false;
      const [current] = await db
        .select()
        .from(schema.loyaltyEarnRule)
        .where(eq(schema.loyaltyEarnRule.id, rule.id))
        .for('update')
        .limit(1);
      if (!current?.is_active) return false;
      let points = current.points_fixed ?? 0;
      if (current.budget_points_total !== null) {
        points = Math.min(points, current.budget_points_total - current.awarded_points_total);
      }
      if (program.max_balance !== null) {
        points = Math.min(
          points,
          program.max_balance - member.balance_available - member.balance_pending,
        );
      }
      if (points <= 0) return false;
      const immediate = current.pending_override === 'immediate';
      const movement = await creditPoints({
        program,
        memberId: member.id,
        points,
        status: immediate ? 'available' : 'pending',
        availableAt: immediate
          ? null
          : program.pending_mode === 'fixed_days'
            ? new Date(now.getTime() + program.pending_days * 86_400_000)
            : now,
        entryType: 'earn',
        sourceType: 'customer',
        sourceId: member.customer_id,
        ruleType: 'signup',
        earnRuleId: current.id,
        key: `earn:signup:${member.id}`,
        actor: SYSTEM,
        countsAsActivity: true,
        ...(current.expiry_months_override
          ? { expiryMonthsOverride: current.expiry_months_override }
          : {}),
      });
      if (!movement.created) return false;
      await countAward(environment, current, points);
      await emit(jobContext(environment), 'loyalty.points_earned', member.id, {
        member_id: lmb(member.id),
        customer_id: cus(member.customer_id),
        ledger_entry_id: lle(movement.entry.id),
        points,
        status: immediate ? 'available' : 'pending',
        earn_rule_id: ler(current.id),
        rule_type: 'signup',
        source_type: 'customer',
        source_id: cus(member.customer_id),
        order_id: null,
        available_at: null,
        expires_at: null,
        breakdown_summary: null,
        balance_after: {
          available: movement.member.balance_available,
          pending: movement.member.balance_pending,
        },
      });
      await evaluateUpgrade(jobContext(environment), program, member.id, now);
      return true;
    });
    if (done) awarded += 1;
  }
  return awarded;
}

type EventWork = schema.LoyaltyEventWorkRow;
type ReviewFacts = {
  customer_id?: string;
  rating?: number;
  body_length?: number;
  verified_purchase?: boolean;
  has_media?: boolean;
};
type ReviewConditions = {
  min_rating?: number;
  min_body_length?: number;
  require_verified_purchase?: boolean;
  require_media?: boolean;
};
const MAX_ATTEMPTS = 5;
const REMOVAL_WINDOW_MS = 30 * 86_400_000;

/** Start of the cap period that contains `at` (calendar periods, UTC). */
export function periodStart(period: string, at: Date): Date | null {
  const y = at.getUTCFullYear();
  const mo = at.getUTCMonth();
  const d = at.getUTCDate();
  switch (period) {
    case 'day':
      return new Date(Date.UTC(y, mo, d));
    case 'week': {
      const monday = (at.getUTCDay() + 6) % 7;
      return new Date(Date.UTC(y, mo, d - monday));
    }
    case 'month':
      return new Date(Date.UTC(y, mo, 1));
    case 'year':
      return new Date(Date.UTC(y, 0, 1));
    default:
      return null; // lifetime
  }
}

/** BR-F20-17: what a member may still earn from a rule in its cap period (null: no cap). */
export async function capRoom(rule: RuleRow, memberId: string, at: Date): Promise<number | null> {
  if (rule.cap_period === null) return null;
  if (rule.cap_count_per_member === null && rule.cap_points_per_member === null) return null;
  const since = periodStart(rule.cap_period, at);
  const [used] = await db
    .select({
      count: sql<number>`count(*)::int`,
      points: sql<number>`coalesce(sum(${schema.loyaltyPointsLedger.points}), 0)::int`,
    })
    .from(schema.loyaltyPointsLedger)
    .where(
      and(
        eq(schema.loyaltyPointsLedger.member_id, memberId),
        eq(schema.loyaltyPointsLedger.earn_rule_id, rule.id),
        eq(schema.loyaltyPointsLedger.entry_type, 'earn'),
        since ? sql`${schema.loyaltyPointsLedger.occurred_at} >= ${since}` : undefined,
      ),
    );
  if (rule.cap_count_per_member !== null && (used?.count ?? 0) >= rule.cap_count_per_member) {
    return 0;
  }
  if (rule.cap_points_per_member !== null) {
    return Math.max(0, rule.cap_points_per_member - (used?.points ?? 0));
  }
  return null;
}

function reviewMatches(rule: RuleRow, facts: ReviewFacts, at: Date): boolean {
  if (!live(rule, at)) return false;
  if (rule.rule_type === 'photo_review' && facts.has_media !== true) return false;
  const review = (rule.conditions as { review?: ReviewConditions }).review ?? {};
  if (review.min_rating !== undefined && (facts.rating ?? 0) < review.min_rating) return false;
  if (review.min_body_length !== undefined && (facts.body_length ?? 0) < review.min_body_length) {
    return false;
  }
  if (review.require_verified_purchase === true && facts.verified_purchase !== true) return false;
  if (review.require_media === true && facts.has_media !== true) return false;
  return true;
}

/** BR-F20-20: review and photo review rules on a published review, once per review and rule. */
async function earnReview(environment: Environment, program: Program, work: EventWork) {
  if (program.status !== 'active') return;
  const facts = work.payload as ReviewFacts;
  const customerId = facts.customer_id ? decodePublicId('cus', facts.customer_id) : undefined;
  if (!customerId) return;
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.customer_id, customerId))
    .limit(1);
  if (member?.status !== 'active') return;
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, program.id),
        sql`${schema.loyaltyEarnRule.rule_type} in ('review', 'photo_review')`,
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority));
  for (const rule of rules.filter((candidate) =>
    reviewMatches(candidate, facts, work.occurred_at),
  )) {
    await awardFixed(environment, program, member.id, rule.id, work.occurred_at, {
      key: `earn:review:${work.subject_id}:${rule.id}`,
      sourceType: 'review',
      sourceId: work.subject_id,
      publicSourceId: encodePublicId('rev', work.subject_id),
    });
  }
}

export type AwardSource = {
  key: string;
  sourceType: 'review' | 'consent' | 'birthday' | 'anniversary' | 'social';
  sourceId: string;
  publicSourceId: string;
};

/**
 * One fixed award of a non-purchase rule, within its per-member caps, budget and `max_balance`
 * (truncated, BR-F20-17/18); the rule row is locked so concurrent awards respect the budget.
 */
export async function awardFixed(
  environment: Environment,
  program: Program,
  memberId: string,
  ruleId: string,
  at: Date,
  source: AwardSource,
): Promise<number> {
  const [current] = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(eq(schema.loyaltyEarnRule.id, ruleId))
    .for('update')
    .limit(1);
  if (!current?.is_active) return 0;
  let points = current.points_fixed ?? 0;
  const room = await capRoom(current, memberId, at);
  if (room !== null) points = Math.min(points, room);
  if (current.budget_points_total !== null) {
    points = Math.min(points, current.budget_points_total - current.awarded_points_total);
  }
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.id, memberId))
    .limit(1);
  if (!member) return 0;
  if (program.max_balance !== null) {
    points = Math.min(
      points,
      program.max_balance - member.balance_available - member.balance_pending,
    );
  }
  if (points <= 0) return 0;
  const immediate = current.pending_override === 'immediate';
  const movement = await creditPoints({
    program,
    memberId,
    points,
    status: immediate ? 'available' : 'pending',
    availableAt: immediate ? null : at,
    entryType: 'earn',
    sourceType: source.sourceType,
    sourceId: source.sourceId,
    ruleType: current.rule_type,
    earnRuleId: current.id,
    key: source.key,
    actor: SYSTEM,
    countsAsActivity: true,
    ...(current.expiry_months_override
      ? { expiryMonthsOverride: current.expiry_months_override }
      : {}),
  });
  if (!movement.created) return 0;
  await countAward(environment, current, points);
  await emit(jobContext(environment), 'loyalty.points_earned', memberId, {
    member_id: lmb(memberId),
    customer_id: cus(member.customer_id),
    ledger_entry_id: lle(movement.entry.id),
    points,
    status: immediate ? 'available' : 'pending',
    earn_rule_id: ler(current.id),
    rule_type: current.rule_type,
    source_type: source.sourceType,
    source_id: source.publicSourceId,
    order_id: null,
    available_at: null,
    expires_at: null,
    breakdown_summary: null,
    balance_after: {
      available: movement.member.balance_available,
      pending: movement.member.balance_pending,
    },
  });
  await evaluateUpgrade(jobContext(environment), program, memberId, at);
  return points;
}

/** A rule that is on and inside its window at `at`. */
function live(rule: RuleRow, at: Date): boolean {
  return (
    rule.is_active &&
    rule.points_fixed !== null &&
    (rule.starts_at === null || rule.starts_at <= at) &&
    (rule.ends_at === null || rule.ends_at > at)
  );
}

/** BR-F20-15: the newsletter opt-in rule, once per customer lifetime (`earn:newsletter:{member}`). */
async function earnNewsletter(environment: Environment, program: Program, work: EventWork) {
  if (program.status !== 'active') return;
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.customer_id, work.subject_id))
    .limit(1);
  if (member?.status !== 'active') return;
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, program.id),
        eq(schema.loyaltyEarnRule.rule_type, 'newsletter_opt_in'),
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority));
  const rule = rules.find((candidate) => live(candidate, work.occurred_at));
  if (!rule) return;
  await awardFixed(environment, program, member.id, rule.id, work.occurred_at, {
    key: `earn:newsletter:${member.id}`,
    sourceType: 'consent',
    sourceId: work.subject_id,
    publicSourceId: cus(work.subject_id),
  });
}

/** BR-F20-20: a review rejected or deleted within 30 days of its award gives the points back. */
async function reverseReview(environment: Environment, program: Program, work: EventWork) {
  const earned = await db
    .select()
    .from(schema.loyaltyPointsLedger)
    .where(
      and(
        eq(schema.loyaltyPointsLedger.source_type, 'review'),
        eq(schema.loyaltyPointsLedger.source_id, work.subject_id),
        eq(schema.loyaltyPointsLedger.entry_type, 'earn'),
        sql`${schema.loyaltyPointsLedger.occurred_at} >= ${new Date(work.occurred_at.getTime() - REMOVAL_WINDOW_MS)}`,
      ),
    );
  for (const entry of earned) {
    const movement = await debitPoints({
      program,
      memberId: entry.member_id,
      points: entry.points,
      allowDebt: true,
      preferLotId: entry.lot_id,
      includePending: true,
      entryType: 'earn_reversal',
      sourceType: 'review',
      sourceId: work.subject_id,
      relatedEntryId: entry.id,
      ruleType: entry.rule_type,
      reasonCode: 'review_removed',
      key: `rev:review:${work.subject_id}:${entry.id}`,
      actor: SYSTEM,
    });
    if (!movement.created) continue;
    await emit(jobContext(environment), 'loyalty.points_reversed', entry.member_id, {
      member_id: lmb(entry.member_id),
      customer_id: cus(entry.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      related_entry_id: lle(entry.id),
      points: entry.points,
      direction: 'earn_reversed',
      reason: 'review_removed',
      order_id: null,
      refund_id: null,
      debt_after: movement.member.points_debt,
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
      },
    });
  }
}

/** Queued engagement events (reviews), oldest first. */
export async function drainEventWork(
  environment: Environment,
  program: Program,
  now: Date,
): Promise<number> {
  const rows = await db
    .select()
    .from(schema.loyaltyEventWork)
    .where(
      and(
        isNull(schema.loyaltyEventWork.processed_at),
        // Guest claims and order history need F18 order reads: the drains of the order earning.
        sql`${schema.loyaltyEventWork.kind} not in ('guest_claim', 'order_history')`,
      ),
    )
    .orderBy(asc(schema.loyaltyEventWork.created_at))
    .limit(BATCH);
  let done = 0;
  for (const row of rows) {
    try {
      await db.transaction(async () => {
        if (row.kind === 'review_published') await earnReview(environment, program, row);
        else if (row.kind === 'newsletter_opt_in') await earnNewsletter(environment, program, row);
        else await reverseReview(environment, program, row);
        await db
          .update(schema.loyaltyEventWork)
          .set({ processed_at: now, attempts: row.attempts + 1 })
          .where(eq(schema.loyaltyEventWork.id, row.id));
      });
      done += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      await db
        .update(schema.loyaltyEventWork)
        .set({
          attempts,
          last_error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          ...(attempts >= MAX_ATTEMPTS ? { processed_at: now } : {}),
        })
        .where(eq(schema.loyaltyEventWork.id, row.id));
    }
  }
  return done;
}

/** The rules of the type that are live now, by priority. */
async function liveRules(program: Program, type: RuleRow['rule_type'], now: Date) {
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, program.id),
        eq(schema.loyaltyEarnRule.rule_type, type),
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority), asc(schema.loyaltyEarnRule.created_at));
  return rules.filter((rule) => live(rule, now));
}

/**
 * §9.6 `social_follow.claim`: a member says they followed the page of a live `social_follow` rule
 * and gets its points, once per rule (`earn:social:{customer}:{rule}`). Null: no such rule.
 */
export async function claimSocial(
  environment: Environment,
  program: Program,
  member: schema.LoyaltyMemberRow,
  ruleId: string,
  now: Date,
): Promise<{ points: number; entryId: string | null } | null> {
  const rule = (await liveRules(program, 'social_follow', now)).find((row) => row.id === ruleId);
  if (!rule) return null;
  const key = `earn:social:${member.customer_id}:${rule.id}`;
  const points = await awardFixed(environment, program, member.id, rule.id, now, {
    key,
    sourceType: 'social',
    sourceId: member.customer_id,
    publicSourceId: cus(member.customer_id),
  });
  if (points === 0) return { points: 0, entryId: null };
  const [entry] = await db
    .select({ id: schema.loyaltyPointsLedger.id })
    .from(schema.loyaltyPointsLedger)
    .where(eq(schema.loyaltyPointsLedger.idempotency_key, key))
    .limit(1);
  return { points, entryId: entry?.id ?? null };
}

/** `social_follow` rules the member has claimed (raw ids). */
export async function claimedRules(memberId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: schema.loyaltyPointsLedger.earn_rule_id })
    .from(schema.loyaltyPointsLedger)
    .where(
      and(
        eq(schema.loyaltyPointsLedger.member_id, memberId),
        eq(schema.loyaltyPointsLedger.source_type, 'social'),
        eq(schema.loyaltyPointsLedger.entry_type, 'earn'),
      ),
    );
  return rows.flatMap((row) => (row.id ? [row.id] : []));
}

/**
 * §9.6 `earn_preview`: what the member gets for a review, a review with a photo (both rules), a
 * birthday and a referral, from the live rules; types without one are left out.
 */
export async function earnPreview(program: Program, now: Date): Promise<Record<string, number>> {
  if (program.status !== 'active') return {};
  const sum = (rules: RuleRow[]) =>
    rules.reduce((total, rule) => total + (rule.points_fixed ?? 0), 0);
  const review = sum(await liveRules(program, 'review', now));
  const photo = sum(await liveRules(program, 'photo_review', now));
  const birthday = (await liveRules(program, 'birthday', now))[0]?.points_fixed ?? 0;
  const [referral] = await db
    .select({ reward: schema.referralProgram.referrer_reward })
    .from(schema.referralProgram)
    .where(eq(schema.referralProgram.status, 'active'))
    .limit(1);
  const values: Record<string, number> = {
    review_points: review,
    photo_review_points: photo > 0 ? review + photo : 0,
    birthday_points: birthday,
    referral_points: referral?.reward.type === 'points' ? referral.reward.points : 0,
  };
  return Object.fromEntries(Object.entries(values).filter(([, points]) => points > 0));
}
