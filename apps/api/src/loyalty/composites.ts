import {
  channelList,
  decodePublicId,
  encodePublicId,
  LOYALTY_SETUP_TEMPLATES,
  LOYALTY_SIMULATE_MAX_ORDERS,
  LOYALTY_TEMPLATE_POINT_VALUE,
  loyaltyEarnRuleCreate,
  loyaltyError,
  loyaltyLedgerList,
  loyaltyLotList,
  loyaltyMemberGet,
  loyaltyProgramCreate,
  loyaltyProgramGet,
  loyaltyRewardCreate,
  loyaltyTierCreate,
  loyaltyTierGet,
  type LoyaltyLedgerEntry,
  type loyaltyMemberExplainBalance,
  type loyaltyProgramSimulate,
  type LoyaltySetupTemplate,
  type loyaltySetupFromTemplate,
  type Operation,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf, invalid } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import { orderTotalsByChannel } from '../orders/loyalty-links.js';

// F20 §9.7 MCP composites (slice F20.14). Setup and the balance explanation run the loyalty
// operations themselves (validation, audit and events stay theirs); the simulation reads F20's own
// earn history, program, tiers and members, and F18's order sums for a program without earnings.

type Handler = (input: unknown, context: OperationContext) => Promise<unknown>;
const DAY = 86_400_000;

/** The template a program was made from, kept in its metadata. */
const TEMPLATE_KEY = 'setup_template';

/** Estimates use doubles; rounding follows the program's mode. */
function roundPoints(value: number, mode: string): number {
  const fixed = Math.round(value * 1e6) / 1e6; // drop floating noise before rounding
  if (mode === 'ceil') return Math.ceil(fixed);
  if (mode === 'round_half_up') return Math.floor(fixed + 0.5);
  return Math.floor(fixed);
}

/** Points valued at a point value, as a 2-place decimal string (half up). */
function costOf(points: number, pointValue: string): string {
  const cents = Math.round(points * Number(pointValue) * 100 + Number.EPSILON);
  return (cents / 100).toFixed(2);
}

export function compositeHandlers(handlers: OperationHandlers) {
  /** Runs a loyalty (or F05 read) operation as part of the composite, with its own permissions. */
  async function run<O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    context: OperationContext,
    extraPermissions: readonly string[] = [],
  ): Promise<z.output<O['output']>> {
    const handler = handlers.get(operation.name) as Handler | undefined;
    if (!handler) throw new Error(`No handler for ${operation.name}`);
    const permissions = new Set([...context.principal.permissions, ...extraPermissions]);
    const service = {
      ...context,
      operation: operation.name,
      principal: { ...context.principal, permissions },
    } as OperationContext;
    return (await handler(parseInput(operation.input, input), service)) as z.output<O['output']>;
  }

  // -------------------------------------------------------------------------------------------
  // loyalty_setup_from_template

  async function templateChannels(
    input: { currency: string; channel_ids?: string[] | undefined },
    context: OperationContext,
  ): Promise<string[]> {
    if (input.channel_ids) return input.channel_ids;
    const found: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await run(channelList, { first: 100, ...(after ? { after } : {}) }, context, [
        'channels:read',
      ]);
      for (const channel of result.items) {
        if (channel.currency_code === input.currency && channel.status !== 'deleting') {
          found.push(channel.id);
        }
      }
      if (!result.page_info.has_next_page || !result.page_info.end_cursor) break;
      after = result.page_info.end_cursor;
    }
    return found;
  }

  async function existingSetup(environmentId: string, programId: string) {
    const [tiers, rewards, rules] = [
      await db
        .select({ id: schema.loyaltyTier.id })
        .from(schema.loyaltyTier)
        .where(eq(schema.loyaltyTier.program_id, programId))
        .orderBy(schema.loyaltyTier.rank),
      await db
        .select({ id: schema.loyaltyReward.id })
        .from(schema.loyaltyReward)
        .where(eq(schema.loyaltyReward.environment_id, environmentId))
        .orderBy(schema.loyaltyReward.sort),
      await db
        .select({ id: schema.loyaltyEarnRule.id })
        .from(schema.loyaltyEarnRule)
        .where(
          and(
            eq(schema.loyaltyEarnRule.program_id, programId),
            eq(schema.loyaltyEarnRule.is_system, false),
          ),
        )
        .orderBy(schema.loyaltyEarnRule.priority),
    ];
    return {
      tier_ids: tiers.map((row) => encodePublicId('ltr', row.id)),
      reward_ids: rewards.map((row) => encodePublicId('lrw', row.id)),
      earn_rule_ids: rules.map((row) => encodePublicId('ler', row.id)),
    };
  }

  const setupFromTemplate = (async (input, context) => {
    const environment = environmentOf(context);
    const template: LoyaltySetupTemplate = input.template;
    const definition = LOYALTY_SETUP_TEMPLATES[template];
    const [existing] = await db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.environment_id, environment.id))
      .limit(1);
    if (existing) {
      // Idempotent: the same template answers what it made; anything else is a second program.
      if (existing.metadata[TEMPLATE_KEY] !== template) {
        throw loyaltyError('LOYALTY_PROGRAM_EXISTS');
      }
      return {
        created: false,
        template,
        program: await run(loyaltyProgramGet, {}, context),
        ...(await existingSetup(environment.id, existing.id)),
      };
    }
    if (definition.tiers.length > 0 && !input.tier_names) throw invalid('tier_names', 'required');
    const rate = Number(input.target_return_percent);
    if (!(rate > 0 && rate <= 50)) throw invalid('target_return_percent', 'out_of_range');
    const pointValue = LOYALTY_TEMPLATE_POINT_VALUE;
    // return % = earn per unit × point value × 100 (§5.2 note).
    const earnPerUnit = (rate / (Number(pointValue) * 100)).toFixed(4);
    const channelIds = await templateChannels(input, context);

    const created = await run(
      loyaltyProgramCreate,
      {
        name: input.name,
        ...(input.points_name ? { points_name: input.points_name } : {}),
        ...(input.points_name_singular ? { points_name_singular: input.points_name_singular } : {}),
        ...definition.program,
        liability_currency: input.currency,
        liability_point_value_amount: pointValue,
        ...(definition.tiers.length > 0 && definition.program.tier_metric === 'spend'
          ? { tier_spend_currency: input.currency }
          : {}),
        channels: channelIds.map((channel_id) => ({
          channel_id,
          earn_points_per_unit: earnPerUnit,
          point_value_amount: pointValue,
        })),
      },
      context,
    );
    const programId = decodePublicId('lpg', created.id);
    if (programId) {
      await db
        .update(schema.loyaltyProgram)
        .set({ metadata: { ...created.metadata, [TEMPLATE_KEY]: template } })
        .where(eq(schema.loyaltyProgram.id, programId));
    }

    const tierIds: string[] = [];
    for (const [index, tier] of definition.tiers.entries()) {
      const row = await run(
        loyaltyTierCreate,
        {
          name: input.tier_names?.[index] ?? String(index),
          threshold_value: tier.threshold_value,
          earn_multiplier: tier.earn_multiplier,
          ...(tier.free_shipping ? { benefits: { free_shipping: { enabled: true } } } : {}),
        },
        context,
      );
      tierIds.push(row.id);
    }

    const rewardIds: string[] = [];
    for (const [index, value] of definition.reward_values.entries()) {
      const row = await run(
        loyaltyRewardCreate,
        {
          reward_type: 'fixed_amount_off',
          // Merchant data, not a UI string: the amount and the currency code.
          name: `${value} ${input.currency}`,
          points_cost: Math.round(Number(value) / Number(pointValue)),
          value_by_currency: { [input.currency]: value },
          redeem_in: 'both',
          sort: index,
        },
        context,
      );
      rewardIds.push(row.id);
    }

    const ruleIds: string[] = [];
    for (const [index, rule] of definition.rules.entries()) {
      const row = await run(
        loyaltyEarnRuleCreate,
        {
          rule_type: rule.rule_type,
          // Like the system rule `purchase`: the rule type names it until the merchant renames it.
          name: rule.rule_type,
          award_mode: 'fixed',
          points_fixed: rule.points,
          priority: index + 1,
          pending_override: 'immediate',
        },
        context,
      );
      ruleIds.push(row.id);
    }

    return {
      created: true,
      template,
      program: await run(loyaltyProgramGet, {}, context),
      tier_ids: tierIds,
      reward_ids: rewardIds,
      earn_rule_ids: ruleIds,
    };
  }) satisfies OperationHandler<typeof loyaltySetupFromTemplate>;

  // -------------------------------------------------------------------------------------------
  // loyalty_program_simulate

  type Breakdown = {
    currency?: string;
    raw?: string;
    earn_points_per_unit?: string;
    campaign_mult?: string;
    tier?: { tier_id: string; multiplier: string } | null;
    applied_rule_ids?: string[];
    lines?: { points: string; rate: string; line_mult: string; rule_ids?: string[] }[];
  };

  const simulate = (async (input, context) => {
    const environment = environmentOf(context);
    const [program] = await db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.environment_id, environment.id))
      .limit(1);
    if (!program) throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    const changes = input.changes;
    const now = new Date();
    const days = input.sample.last_n_days;
    const from = new Date(now.getTime() - days * DAY);

    // Proposed earn rate per currency, from the channel changes (orders carry their currency).
    const programChannels = await db
      .select()
      .from(schema.loyaltyProgramChannel)
      .where(eq(schema.loyaltyProgramChannel.program_id, program.id));
    const rateByCurrency = new Map<string, number>();
    const rateByChannel = new Map<string, number>();
    for (const [index, change] of (changes.channels ?? []).entries()) {
      const raw = decodePublicId('chn', change.channel_id);
      const channel = programChannels.find((row) => row.channel_id === raw);
      if (!channel) throw invalid(`changes.channels.${String(index)}.channel_id`, 'not_in_program');
      if (change.earn_points_per_unit === undefined) continue;
      const rate = Number(change.earn_points_per_unit);
      rateByChannel.set(channel.channel_id, rate);
      if (!rateByCurrency.has(channel.currency)) rateByCurrency.set(channel.currency, rate);
    }
    const tiers = await db
      .select()
      .from(schema.loyaltyTier)
      .where(
        and(eq(schema.loyaltyTier.program_id, program.id), eq(schema.loyaltyTier.status, 'active')),
      )
      .orderBy(schema.loyaltyTier.rank);
    const tierChange = new Map<
      string,
      { earn_multiplier?: string | undefined; threshold_value?: string | undefined }
    >();
    for (const [index, change] of (changes.tiers ?? []).entries()) {
      const raw = decodePublicId('ltr', change.tier_id);
      if (!tiers.some((tier) => tier.id === raw)) {
        throw invalid(`changes.tiers.${String(index)}.tier_id`, 'not_found');
      }
      tierChange.set(change.tier_id, change);
    }
    const rules = await db
      .select()
      .from(schema.loyaltyEarnRule)
      .where(eq(schema.loyaltyEarnRule.program_id, program.id));
    type RuleChange = NonNullable<typeof changes.rules>[number];
    const ruleChange = new Map<string, { rule: (typeof rules)[number]; change: RuleChange }>();
    for (const [index, change] of (changes.rules ?? []).entries()) {
      const raw = decodePublicId('ler', change.rule_id);
      const rule = rules.find((row) => row.id === raw);
      if (!rule) throw invalid(`changes.rules.${String(index)}.rule_id`, 'not_found');
      ruleChange.set(change.rule_id, { rule, change });
    }
    /** New ÷ old multiplier of the changed rules among `ids` with that scope. */
    const multiplierRatio = (ids: readonly string[] | undefined, scope: 'line' | 'order') =>
      (ids ?? []).reduce((ratio, id) => {
        const entry = ruleChange.get(id);
        if (entry?.rule.scope !== scope || entry.rule.multiplier === null) return ratio;
        const before = Number(entry.rule.multiplier);
        const after =
          entry.change.is_active === false ? 1 : Number(entry.change.multiplier ?? before);
        return before > 0 ? (ratio * after) / before : ratio;
      }, 1);
    /** A line's points with the changed rules: its multiplier, and its own rate per unit. */
    const lineRatio = (line: NonNullable<Breakdown['lines']>[number], channelRate: number) => {
      let ratio = multiplierRatio(line.rule_ids, 'line');
      for (const id of line.rule_ids ?? []) {
        const entry = ruleChange.get(id);
        const own = entry?.rule.points_per_unit_override ?? null;
        if (!entry || own === null || Number(line.rate) === 0) continue;
        const after =
          entry.change.is_active === false
            ? channelRate
            : Number(entry.change.points_per_unit_override ?? line.rate);
        ratio *= after / Number(line.rate);
      }
      return ratio;
    };
    /** Points of a separate ledger entry of a rule (fixed awards). */
    const bonusPoints = (ruleId: string | null, points: number) => {
      const entry = ruleId ? ruleChange.get(encodePublicId('ler', ruleId)) : undefined;
      if (!entry) return points;
      if (entry.change.is_active === false) return 0;
      return entry.change.points_fixed ?? points;
    };

    const roundingNew = changes.program?.rounding_mode ?? program.rounding_mode;
    const capNew =
      changes.program?.max_points_per_order === undefined
        ? program.max_points_per_order
        : changes.program.max_points_per_order;
    const valueNew =
      changes.program?.liability_point_value_amount ?? program.liability_point_value_amount;

    // The newest orders with purchase points in the period, then all their purchase earn entries.
    const rows = (
      await db.execute<{
        order_id: string;
        points: number;
        earn_rule_id: string | null;
        breakdown: Breakdown | null;
      }>(sql`
        with recent as (
          select order_id, max(occurred_at) as at from loyalty_points_ledger
          where program_id = ${program.id} and entry_type = 'earn' and rule_type = 'purchase'
            and order_id is not null and occurred_at >= ${from.toISOString()}::timestamptz
          group by order_id order by at desc limit ${LOYALTY_SIMULATE_MAX_ORDERS + 1}
        )
        select l.order_id, l.points, l.earn_rule_id::text as earn_rule_id, l.breakdown from loyalty_points_ledger l
        join recent r on r.order_id = l.order_id
        where l.program_id = ${program.id} and l.entry_type = 'earn' and l.rule_type = 'purchase'`)
    ).rows;
    const byOrder = new Map<string, { actual: number; base: number | null; bonus: number }>();
    for (const row of rows) {
      const order = byOrder.get(row.order_id) ?? { actual: 0, base: null, bonus: 0 };
      order.actual += row.points;
      const breakdown = row.breakdown ?? {};
      if (breakdown.applied_rule_ids === undefined) {
        order.bonus += bonusPoints(row.earn_rule_id, row.points);
      } else {
        const rateOld = Number(breakdown.earn_points_per_unit ?? 0);
        const rateNew = rateByCurrency.get(breakdown.currency ?? '') ?? rateOld;
        const tierOld = breakdown.tier ? Number(breakdown.tier.multiplier) : 1;
        const changed = breakdown.tier ? tierChange.get(breakdown.tier.tier_id) : undefined;
        const tierNew = changed?.earn_multiplier ? Number(changed.earn_multiplier) : tierOld;
        const applied = breakdown.applied_rule_ids;
        const raw = (breakdown.lines ?? []).reduce(
          (sum, line) => sum + Number(line.points) * (lineRatio(line, rateOld) - 1),
          Number(breakdown.raw ?? 0),
        );
        const campaign = Math.min(
          Math.max(Number(breakdown.campaign_mult ?? 1) * multiplierRatio(applied, 'order'), 1),
          10,
        );
        const scaled = rateOld > 0 ? (raw * rateNew) / rateOld : 0;
        order.base = roundPoints(scaled * campaign * tierNew, roundingNew);
      }
      byOrder.set(row.order_id, order);
    }
    const truncated = byOrder.size > LOYALTY_SIMULATE_MAX_ORDERS;
    let current = 0;
    let proposed = 0;
    let evaluated = 0;
    for (const order of byOrder.values()) {
      if (evaluated >= LOYALTY_SIMULATE_MAX_ORDERS) break;
      evaluated += 1;
      current += order.actual;
      let total = (order.base ?? 0) + order.bonus;
      if (capNew !== null) total = Math.min(total, capNew);
      proposed += total;
    }
    // Changed rules of another type (sign-up, review, …): their own entries, on both sides.
    const otherRules = [...ruleChange.values()].filter(({ rule }) => rule.rule_type !== 'purchase');
    if (otherRules.length > 0) {
      const entries = await db
        .select({
          rule_id: schema.loyaltyPointsLedger.earn_rule_id,
          points: schema.loyaltyPointsLedger.points,
        })
        .from(schema.loyaltyPointsLedger)
        .where(
          and(
            eq(schema.loyaltyPointsLedger.program_id, program.id),
            eq(schema.loyaltyPointsLedger.entry_type, 'earn'),
            sql`${schema.loyaltyPointsLedger.occurred_at} >= ${from}`,
            inArray(
              schema.loyaltyPointsLedger.earn_rule_id,
              otherRules.map(({ rule }) => rule.id),
            ),
          ),
        );
      for (const entry of entries) {
        current += entry.points;
        proposed += bonusPoints(entry.rule_id, entry.points);
      }
    }
    // Nothing earned on purchases yet: what the store's orders of the period would have given.
    const fromOrders = byOrder.size === 0;
    if (fromOrders) {
      for (const sum of await orderTotalsByChannel(from)) {
        const channel = programChannels.find((row) => row.channel_id === sum.channel_id);
        if (!channel?.is_enabled) continue;
        const rate = Number(channel.earn_points_per_unit);
        evaluated += sum.orders;
        current += roundPoints(Number(sum.amount) * rate, program.rounding_mode);
        proposed += roundPoints(
          Number(sum.amount) * (rateByChannel.get(channel.channel_id) ?? rate),
          roundingNew,
        );
      }
    }

    // Tier distribution now, and as the proposed ladder would place the members.
    const members = await db
      .select({
        tier_id: schema.loyaltyMember.tier_id,
        qualifying: schema.loyaltyMember.tier_qualifying_value,
      })
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          inArray(schema.loyaltyMember.status, ['active', 'suspended']),
        ),
      );
    const tierRows = tiers.map((tier) => {
      const id = encodePublicId('ltr', tier.id);
      const change = tierChange.get(id);
      return {
        id,
        raw: tier.id,
        name: tier.name,
        invite: tier.is_invite_only,
        threshold: Number(change?.threshold_value ?? tier.threshold_value),
      };
    });
    const scale = program.tier_metric === 'points' && current > 0 ? proposed / current : 1;
    const currentCounts = new Map<string | null, number>();
    const proposedCounts = new Map<string | null, number>();
    const ladder = tierRows
      .filter((tier) => !tier.invite)
      .sort((a, b) => b.threshold - a.threshold);
    for (const member of members) {
      const now = member.tier_id ? encodePublicId('ltr', member.tier_id) : null;
      currentCounts.set(now, (currentCounts.get(now) ?? 0) + 1);
      const invite = tierRows.find((tier) => tier.raw === member.tier_id && tier.invite);
      let next: string | null = invite ? invite.id : null;
      if (!invite && tierRows.length > 0) {
        const value = Number(member.qualifying) * scale;
        next = ladder.find((tier) => value >= tier.threshold)?.id ?? null;
      }
      proposedCounts.set(next, (proposedCounts.get(next) ?? 0) + 1);
    }
    const distribution = (counts: Map<string | null, number>) => [
      ...tierRows.map((tier) => ({
        tier_id: tier.id,
        name: tier.name,
        members: counts.get(tier.id) ?? 0,
      })),
      ...(counts.get(null) ? [{ tier_id: null, name: null, members: counts.get(null) ?? 0 }] : []),
    ];

    const currency = program.liability_currency;
    const money = (points: number, value: string) => ({
      amount: costOf(points, value),
      currency,
    });
    const monthly = (points: number) => Math.round((points * 30) / days);
    return {
      from: from.toISOString(),
      to: now.toISOString(),
      days,
      source: fromOrders ? ('order_history' as const) : ('earn_history' as const),
      orders_evaluated: evaluated,
      truncated,
      points_issued_current: current,
      points_issued_proposed: proposed,
      est_cost_current: money(current, program.liability_point_value_amount),
      est_cost_proposed: money(proposed, valueNew),
      est_monthly_cost_current: money(monthly(current), program.liability_point_value_amount),
      est_monthly_cost_proposed: money(monthly(proposed), valueNew),
      tier_distribution_current: distribution(currentCounts),
      tier_distribution_proposed: distribution(proposedCounts),
      assumptions: [
        ...(fromOrders
          ? ['all_orders_earn', 'order_total_as_basis', 'bonus_rules_not_counted']
          : [
              'bonus_rules_unchanged',
              'channel_by_currency',
              'line_overrides_scaled',
              'gross_of_reversals',
            ]),
        ...(program.tier_metric === 'points' ? ['tier_points_scaled'] : []),
      ],
    };
  }) satisfies OperationHandler<typeof loyaltyProgramSimulate>;

  // -------------------------------------------------------------------------------------------
  // loyalty_member_explain_balance

  function explain(entry: LoyaltyLedgerEntry, ruleType: string | null) {
    const params: Record<string, string | number | null> = { points: entry.points };
    if (entry.order_id) params.order_id = entry.order_id;
    if (entry.source_id) params.source_id = entry.source_id;
    switch (entry.entry_type) {
      case 'earn':
        return { code: `earn.${ruleType ?? entry.source_type}`, params };
      case 'earn_reversal':
        return { code: `earn_reversal.${entry.source_type}`, params };
      case 'redeem':
      case 'redeem_reversal':
        return { code: entry.entry_type, params };
      case 'adjust':
        if (entry.note && entry.is_note_public) params.note = entry.note;
        return { code: `adjust.${entry.reason_code ?? 'other'}`, params };
      case 'expire':
      case 'import':
      case 'debt_settlement':
        return { code: entry.entry_type, params };
    }
  }

  const explainBalance = (async (input, context) => {
    if (!input.id && !input.customer_id) throw invalid('id', 'required');
    const member = await run(
      loyaltyMemberGet,
      input.id ? { id: input.id } : { customer_id: input.customer_id },
      context,
    );
    const [lots, ledger] = [
      await run(
        loyaltyLotList,
        { member_id: member.id, status: ['pending', 'available'] },
        context,
      ),
      await run(loyaltyLedgerList, { member_id: member.id, first: 20 }, context),
    ];
    const open = lots.items.filter((lot) => lot.points_remaining > 0);
    const pending = new Map<string | null, number>();
    const expiries = new Map<string, number>();
    for (const lot of open) {
      if (lot.status === 'pending') {
        const day = lot.available_at ? lot.available_at.slice(0, 10) : null;
        pending.set(day, (pending.get(day) ?? 0) + lot.points_remaining);
      } else if (lot.expires_at) {
        const day = lot.expires_at.slice(0, 10);
        expiries.set(day, (expiries.get(day) ?? 0) + lot.points_remaining);
      }
    }
    // Rule types are kept on the ledger row; the presented entry does not carry them.
    const rawIds = ledger.items.flatMap((entry) => {
      const raw = decodePublicId('lle', entry.id);
      return raw ? [raw] : [];
    });
    const types =
      rawIds.length === 0
        ? []
        : await db
            .select({
              id: schema.loyaltyPointsLedger.id,
              rule_type: schema.loyaltyPointsLedger.rule_type,
            })
            .from(schema.loyaltyPointsLedger)
            .where(inArray(schema.loyaltyPointsLedger.id, rawIds));
    const ruleTypeOf = new Map(types.map((row) => [encodePublicId('lle', row.id), row.rule_type]));
    const tier = member.tier_id ? await run(loyaltyTierGet, { id: member.tier_id }, context) : null;
    return {
      member,
      tier: tier ? { id: tier.id, name: tier.name } : null,
      // As redemption sees it: nothing while there is debt (§8.5).
      spendable_points:
        member.points_debt > 0 ? 0 : Math.max(0, member.balance_available - member.balance_held),
      lots: open,
      pending_schedule: [...pending.entries()]
        .map(([available_on, points]) => ({ available_on, points }))
        .sort((a, b) => (a.available_on ?? '9999').localeCompare(b.available_on ?? '9999')),
      expiries: [...expiries.entries()]
        .map(([expires_on, points]) => ({ expires_on, points }))
        .sort((a, b) => a.expires_on.localeCompare(b.expires_on)),
      debt_points: member.points_debt,
      recent_entries: ledger.items.map((entry) => ({
        ...entry,
        explanation: explain(entry, ruleTypeOf.get(entry.id) ?? null),
      })),
    };
  }) satisfies OperationHandler<typeof loyaltyMemberExplainBalance>;

  return { setupFromTemplate, simulate, explainBalance };
}
