import { encodePublicId } from '@commerce/contracts';
import { and, asc, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { awardFixed } from './engagement.js';
import { creditPoints, lle } from './points.js';
import type { LoyaltyChannels, LoyaltyCustomers } from './ports.js';

// F20.4 birthday points (AC-F20-19, BR-F20-15, E11, E12) and the F20.7 tier birthday gift
// (BR-F20-48). The points job runs this every 15 minutes; each award has a ledger key per customer
// and year, so a run more or less changes nothing. The day is the store's (F05 time zone).

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type Program = schema.LoyaltyProgramRow;
type RuleRow = schema.LoyaltyEarnRuleRow;

const BATCH = 500;
const DAY_MS = 86_400_000;
const SYSTEM = { type: 'system', id: null } as const;
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);

/** `conditions.birthday` of a rule (§5.6.1), with the defaults of the spec example. */
export type BirthdayConditions = {
  days_before: number;
  min_membership_days: number;
  birth_date_stable_days: number;
};

const count = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;

export function birthdayConditions(rule: RuleRow | undefined): BirthdayConditions {
  const raw = ((rule?.conditions ?? {}) as { birthday?: Record<string, unknown> }).birthday ?? {};
  return {
    days_before: Math.min(count(raw['days_before'], 0), 31),
    min_membership_days: count(raw['min_membership_days'], 30),
    birth_date_stable_days: count(raw['birth_date_stable_days'], 30),
  };
}

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The day a birthday is kept in `year`: 29 February is 28 February in other years (E12). */
export function observedBirthday(birthDate: string, year: number): string {
  const monthDay = birthDate.slice(5, 10);
  return `${year}-${monthDay === '02-29' && !isLeap(year) ? '02-28' : monthDay}`;
}

/** The store's calendar day of `now` (`YYYY-MM-DD`). */
export function localDay(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** The `MM-DD` birthdays that fall on `today` … `today + daysBefore` (29 February on a 28th). */
export function birthdayWindow(today: string, daysBefore: number): string[] {
  const days = new Set<string>();
  for (let offset = 0; offset <= daysBefore; offset++) {
    const day = addDays(today, offset);
    days.add(day.slice(5));
    if (day.slice(5) === '02-28' && !isLeap(Number(day.slice(0, 4)))) days.add('02-29');
  }
  return [...days];
}

/** The next kept birthday from `today` on: its day and how many days away it is. */
export function nextBirthday(birthDate: string, today: string): { day: string; daysAway: number } {
  const year = Number(today.slice(0, 4));
  let day = observedBirthday(birthDate, year);
  if (day < today) day = observedBirthday(birthDate, year + 1);
  return { day, daysAway: daysBetween(today, day) };
}

/** The live rule of a yearly type with the lowest priority value (one award per customer and year). */
async function yearlyRule(
  program: Program,
  type: 'birthday' | 'account_anniversary',
  now: Date,
): Promise<RuleRow | undefined> {
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, program.id),
        eq(schema.loyaltyEarnRule.rule_type, type),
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

/** tier id → birthday gift points of the program's active tiers that give one. */
async function tierGifts(program: Program): Promise<Map<string, number>> {
  const tiers = await db
    .select({ id: schema.loyaltyTier.id, benefits: schema.loyaltyTier.benefits })
    .from(schema.loyaltyTier)
    .where(
      and(eq(schema.loyaltyTier.program_id, program.id), eq(schema.loyaltyTier.status, 'active')),
    );
  const gifts = new Map<string, number>();
  for (const tier of tiers) {
    const gift = (tier.benefits as { birthday_gift?: { enabled?: boolean; points?: number } })
      .birthday_gift;
    if (gift?.enabled && (gift.points ?? 0) > 0) gifts.set(tier.id, gift.points ?? 0);
  }
  return gifts;
}

/**
 * Birthday points of the members whose birthday is today (or within the rule's `days_before`),
 * once per customer and year (`earn:birthday:{customer}:{yyyy}`), and the tier's birthday gift on
 * the day itself (`tier_birthday:{customer}:{yyyy}`). Both need membership for
 * `min_membership_days` and a birth date unchanged for `birth_date_stable_days` (E11).
 */
export async function awardBirthdays(
  deps: { customers: LoyaltyCustomers; channels: LoyaltyChannels },
  environment: Environment,
  program: Program,
  now: Date,
): Promise<number> {
  if (program.status !== 'active') return 0;
  const rule = await yearlyRule(program, 'birthday', now);
  const gifts = await tierGifts(program);
  if (!rule && gifts.size === 0) return 0;
  const conditions = birthdayConditions(rule);
  const today = localDay(now, await deps.channels.timezone(environment.id));
  const window = birthdayWindow(today, rule ? conditions.days_before : 0);
  const joinedBy = new Date(now.getTime() - conditions.min_membership_days * DAY_MS);
  const stableSince = new Date(now.getTime() - conditions.birth_date_stable_days * DAY_MS);

  let awarded = 0;
  let after: string | null = null;
  for (;;) {
    const members: schema.LoyaltyMemberRow[] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.status, 'active'),
          after ? sql`${schema.loyaltyMember.id} > ${after}` : undefined,
        ),
      )
      .orderBy(asc(schema.loyaltyMember.id))
      .limit(BATCH);
    if (members.length === 0) break;
    after = members.at(-1)?.id ?? null;
    const birthdays = await deps.customers.birthdays(
      environment.id,
      members.map((member) => member.customer_id),
      window,
    );
    for (const member of members) {
      const birthDate = birthdays.get(member.customer_id);
      if (!birthDate) continue;
      if (member.enrolled_at > joinedBy) continue;
      if (member.birth_date_changed_at && member.birth_date_changed_at > stableSince) continue;
      const next = nextBirthday(birthDate, today);
      const year = next.day.slice(0, 4);
      if (rule && next.daysAway <= conditions.days_before) {
        const points = await db.transaction(() =>
          awardFixed(environment, program, member.id, rule.id, now, {
            key: `earn:birthday:${member.customer_id}:${year}`,
            sourceType: 'birthday',
            sourceId: member.customer_id,
            publicSourceId: cus(member.customer_id),
          }),
        );
        if (points > 0) {
          awarded += 1;
          await db
            .update(schema.loyaltyMember)
            .set({ last_birthday_award_year: Number(year) })
            .where(eq(schema.loyaltyMember.id, member.id));
        }
      }
      const gift = member.tier_id ? gifts.get(member.tier_id) : undefined;
      if (gift && next.daysAway === 0) {
        if (await giveTierGift(environment, program, member, gift, year)) awarded += 1;
      }
    }
    if (members.length < BATCH) break;
  }
  return awarded;
}

/**
 * F20.4 account anniversary (BR-F20-15): the live `account_anniversary` rule on the day (store
 * time zone) the customer's account was created, from the first year on, once per customer and
 * year (`earn:anniv:{customer}:{yyyy}`).
 */
export async function awardAnniversaries(
  deps: { customers: LoyaltyCustomers; channels: LoyaltyChannels },
  environment: Environment,
  program: Program,
  now: Date,
): Promise<number> {
  if (program.status !== 'active') return 0;
  const rule = await yearlyRule(program, 'account_anniversary', now);
  if (!rule) return 0;
  const timezone = await deps.channels.timezone(environment.id);
  const today = localDay(now, timezone);
  const window = birthdayWindow(today, 0);
  let awarded = 0;
  let after: string | null = null;
  for (;;) {
    const found: { customer_id: string; created_on: string }[] = await deps.customers.anniversaries(
      environment.id,
      window,
      timezone,
      after,
      BATCH,
    );
    if (found.length === 0) break;
    after = found.at(-1)?.customer_id ?? null;
    const members = await db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.status, 'active'),
          inArray(
            schema.loyaltyMember.customer_id,
            found.filter((row) => row.created_on < today).map((row) => row.customer_id),
          ),
        ),
      );
    for (const member of members) {
      const points = await db.transaction(() =>
        awardFixed(environment, program, member.id, rule.id, now, {
          key: `earn:anniv:${member.customer_id}:${today.slice(0, 4)}`,
          sourceType: 'anniversary',
          sourceId: member.customer_id,
          publicSourceId: cus(member.customer_id),
        }),
      );
      if (points > 0) awarded += 1;
    }
    if (found.length < BATCH) break;
  }
  return awarded;
}

/** BR-F20-48: the tier's birthday gift, available at once, outside every earn rule. */
async function giveTierGift(
  environment: Environment,
  program: Program,
  member: schema.LoyaltyMemberRow,
  gift: number,
  year: string,
): Promise<boolean> {
  return db.transaction(async () => {
    let points = gift;
    if (program.max_balance !== null) {
      points = Math.min(
        points,
        program.max_balance - member.balance_available - member.balance_pending,
      );
    }
    if (points <= 0) return false;
    const movement = await creditPoints({
      program,
      memberId: member.id,
      points,
      status: 'available',
      availableAt: null,
      entryType: 'earn',
      sourceType: 'birthday',
      sourceId: member.customer_id,
      ruleType: 'birthday',
      key: `tier_birthday:${member.customer_id}:${year}`,
      actor: SYSTEM,
      countsAsActivity: true,
    });
    if (!movement.created) return false;
    await emit(jobContext(environment), 'loyalty.points_earned', member.id, {
      member_id: lmb(member.id),
      customer_id: cus(member.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      points,
      status: 'available',
      earn_rule_id: null,
      rule_type: 'birthday',
      source_type: 'birthday',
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
    return true;
  });
}
