import { encodePublicId } from '@commerce/contracts';
import { and, asc, db, eq, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { ler } from './earn-rules.js';
import { countAward } from './order-earn.js';
import { creditPoints, lle } from './points.js';

// F20.4 non-purchase earning (part 1): the `signup` rule. BR-F20-15: once per member lifetime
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
      return true;
    });
    if (done) awarded += 1;
  }
  return awarded;
}
