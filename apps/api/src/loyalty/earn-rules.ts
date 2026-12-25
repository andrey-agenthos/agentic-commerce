import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  loyaltyError,
  orderGet,
  resolveList,
  type LoyaltyEarnRule,
  type loyaltyEarnRuleCreate,
  type loyaltyEarnRuleDelete,
  type loyaltyEarnRuleGet,
  type loyaltyEarnRuleList,
  type loyaltyEarnRulePreview,
  type loyaltyEarnRuleUpdate,
} from '@commerce/contracts';
import { db, eq, inArray, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { diffFields, emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { earnFacts, previewPurchase } from './order-earn.js';
import type { LoyaltyDependencies } from './ports.js';

// F20.4 §5.6 earn rules (part 1): CRUD with the §5.6 consistency checks. The system purchase rule
// is created with the program; purchase multipliers, per-unit rates and fixed bonuses apply in
// the purchase earn (order-earn.ts).

type RuleRow = schema.LoyaltyEarnRuleRow;
type RuleFields = Partial<
  Pick<
    RuleRow,
    | 'name'
    | 'description'
    | 'award_mode'
    | 'points_fixed'
    | 'points_per_unit_override'
    | 'multiplier'
    | 'scope'
    | 'conditions'
    | 'stacking'
    | 'priority'
    | 'is_active'
    | 'cap_count_per_member'
    | 'cap_points_per_member'
    | 'cap_period'
    | 'budget_points_total'
    | 'pending_override'
    | 'expiry_months_override'
    | 'show_in_storefront'
    | 'storefront_action'
  >
> & { starts_at?: Date | null; ends_at?: Date | null };

export const ler = (id: string) => encodePublicId('ler', id);
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const RULE_SORT: SortColumns = {
  id: sql`r.id`,
  priority: sql`r.priority`,
  created_at: sql`r.created_at`,
};
const SYSTEM_EDITABLE = new Set(['name', 'description', 'points_per_unit_override']);

export function presentRule(row: RuleRow): LoyaltyEarnRule {
  return {
    id: ler(row.id),
    name: row.name,
    description: row.description,
    rule_type: row.rule_type,
    award_mode: row.award_mode,
    points_fixed: row.points_fixed,
    points_per_unit_override: row.points_per_unit_override,
    multiplier: row.multiplier,
    scope: row.scope,
    conditions: row.conditions,
    stacking: row.stacking,
    priority: row.priority,
    is_active: row.is_active,
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
    cap_count_per_member: row.cap_count_per_member,
    cap_points_per_member: row.cap_points_per_member,
    cap_period: row.cap_period,
    budget_points_total: row.budget_points_total,
    awarded_points_total: row.awarded_points_total,
    awarded_count: row.awarded_count,
    pending_override: row.pending_override,
    expiry_months_override: row.expiry_months_override,
    show_in_storefront: row.show_in_storefront,
    storefront_action: row.storefront_action,
    is_system: row.is_system,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const ruleEventData = (row: RuleRow) => ({
  id: ler(row.id),
  name: row.name,
  rule_type: row.rule_type,
  award_mode: row.award_mode,
  is_active: row.is_active,
});

/** §5.6 consistency (LOYALTY_RULE_INVALID with the field at fault). */
export function validateRule(rule: Pick<RuleRow, 'rule_type'> & RuleFields): void {
  const fail = (field: string, reason: string) => {
    throw loyaltyError('LOYALTY_RULE_INVALID', field, { reason });
  };
  const mode = rule.award_mode;
  if (rule.rule_type !== 'purchase') {
    if (mode !== 'fixed') fail('award_mode', 'fixed_only');
    if ((rule.scope ?? 'order') !== 'order') fail('scope', 'order_only');
  }
  if (mode === 'fixed' && (rule.points_fixed ?? null) === null) fail('points_fixed', 'required');
  if (mode === 'multiplier' && (rule.multiplier ?? null) === null) fail('multiplier', 'required');
  if (mode === 'multiplier') {
    const value = Number(rule.multiplier);
    if (!(value >= 1.001 && value <= 10)) fail('multiplier', 'out_of_range');
  }
  if (mode === 'per_currency_unit' && rule.rule_type === 'purchase') {
    if ((rule.points_per_unit_override ?? null) === null && rule.scope === 'line') {
      fail('points_per_unit_override', 'required');
    }
  }
  if (mode === 'fixed' && rule.scope === 'line') fail('scope', 'order_only');
  if (
    ((rule.cap_count_per_member ?? null) !== null ||
      (rule.cap_points_per_member ?? null) !== null) &&
    (rule.cap_period ?? null) === null
  ) {
    fail('cap_period', 'required');
  }
  if (rule.starts_at && rule.ends_at && rule.ends_at <= rule.starts_at)
    fail('ends_at', 'before_start');
  // The shop links to it, so only a web page.
  const url = rule.storefront_action?.['url'];
  if (url !== undefined && url !== null && url !== '') {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {
      fail('storefront_action', 'invalid_url');
    }
  }
}

const toDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : new Date(value);

/** A new rule's fields with their defaults. */
function ruleValues(input: z.output<(typeof loyaltyEarnRuleCreate)['input']>) {
  return {
    name: input.name,
    description: input.description ?? null,
    rule_type: input.rule_type,
    award_mode: input.award_mode,
    points_fixed: input.points_fixed ?? null,
    points_per_unit_override: input.points_per_unit_override ?? null,
    multiplier: input.multiplier ?? null,
    scope: input.scope ?? 'order',
    conditions: (input.conditions ?? {}) as Record<string, unknown>,
    stacking: input.stacking ?? 'max',
    priority: input.priority ?? 100,
    is_active: input.is_active ?? true,
    starts_at: toDate(input.starts_at) ?? null,
    ends_at: toDate(input.ends_at) ?? null,
    cap_count_per_member: input.cap_count_per_member ?? null,
    cap_points_per_member: input.cap_points_per_member ?? null,
    cap_period: input.cap_period ?? null,
    budget_points_total: input.budget_points_total ?? null,
    // BR-F20-14: non-purchase rules are available at once unless set otherwise.
    pending_override:
      input.pending_override ??
      (input.rule_type === 'purchase' || input.rule_type === 'first_order'
        ? 'program_default'
        : 'immediate'),
    expiry_months_override: input.expiry_months_override ?? null,
    show_in_storefront: input.show_in_storefront ?? true,
    storefront_action: input.storefront_action ?? null,
  } satisfies RuleFields & { rule_type: RuleRow['rule_type'] };
}

export function earnRuleHandlers(deps: LoyaltyDependencies, handlers: OperationHandlers) {
  async function programOf(environmentId: string) {
    const [program] = await db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.environment_id, environmentId))
      .limit(1);
    if (!program) throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    return program;
  }

  async function findRule(id: string, lock = false): Promise<RuleRow> {
    const raw = decodePublicId('ler', id);
    if (!raw) throw notFound('id');
    const query = db
      .select()
      .from(schema.loyaltyEarnRule)
      .where(eq(schema.loyaltyEarnRule.id, raw))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  const actor = (context: OperationContext) => ({
    updated_by_type: context.principal.actor.type as RuleRow['updated_by_type'],
    updated_by_id: context.principal.actor.id,
  });

  return {
    ruleList: (async (input, context) => {
      const environment = environmentOf(context);
      const resolved = resolveList(input, {
        sortable: ['priority', 'created_at'],
        defaultSort: [{ field: 'priority', direction: 'asc' }],
      });
      const cursorQuery = {
        op: 'loyalty_earn_rule.list',
        filter: {
          rule_type: input.rule_type ?? null,
          is_active: input.is_active ?? null,
          active_at: input.active_at ?? null,
        },
        sort: resolved.sort,
      };
      const after = resolved.after
        ? context.cursors.verify(resolved.after, cursorQuery)
        : undefined;
      const activeAt = input.active_at ? new Date(input.active_at) : null;
      const found = await db.execute<{ id: string; priority: number; created_at: Date }>(sql`
        select r.id, r.priority, r.created_at from loyalty_earn_rule r
        where r.environment_id = ${environment.id}
          ${input.rule_type ? sql`and r.rule_type = ${input.rule_type}` : sql``}
          ${input.is_active === undefined ? sql`` : sql`and r.is_active = ${input.is_active}`}
          ${activeAt ? sql`and (r.starts_at is null or r.starts_at <= ${activeAt}) and (r.ends_at is null or r.ends_at > ${activeAt})` : sql``}
          ${after ? sql`and ${keysetWhere(resolved.sort, after, RULE_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, RULE_SORT)}
        limit ${resolved.first + 1}`);
      const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyEarnRule)
              .where(inArray(schema.loyaltyEarnRule.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentRule(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof loyaltyEarnRuleList>,

    ruleGet: (async (input) => presentRule(await findRule(input.id))) satisfies OperationHandler<
      typeof loyaltyEarnRuleGet
    >,

    ruleCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      if (program.status === 'archived') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const values = ruleValues(input);
      validateRule(values);
      const [row] = await db
        .insert(schema.loyaltyEarnRule)
        .values({
          id: newId(),
          program_id: program.id,
          ...values,
          created_by_type: context.principal.actor.type as RuleRow['created_by_type'],
          created_by_id: context.principal.actor.id,
          ...actor(context),
        })
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_earn_rule.create',
        action: 'create',
        resource: { type: 'loyalty_earn_rule', id: row.id },
        after: row,
      });
      await emit(context, 'loyalty.earn_rule.created', row.id, ruleEventData(row));
      return presentRule(row);
    }) satisfies OperationHandler<typeof loyaltyEarnRuleCreate>,

    ruleUpdate: (async (input, context) => {
      const before = await findRule(input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      const changes: RuleFields = {};
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined || key === 'id' || key === 'expected_version') continue;
        if (before.is_system && !SYSTEM_EDITABLE.has(key)) {
          throw loyaltyError('LOYALTY_RULE_INVALID', key, { reason: 'system_rule' });
        }
        (changes as Record<string, unknown>)[key] =
          key === 'starts_at' || key === 'ends_at' ? toDate(value as string | null) : value;
      }
      const merged = { ...before, ...changes };
      if (!before.is_system) validateRule(merged);
      if (Object.keys(changes).length === 0) return presentRule(before);
      const [row] = await db
        .update(schema.loyaltyEarnRule)
        .set({ ...changes, version: before.version + 1, ...actor(context) })
        .where(eq(schema.loyaltyEarnRule.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_earn_rule.update',
        action: 'update',
        resource: { type: 'loyalty_earn_rule', id: row.id },
        before,
        after: row,
      });
      await emit(
        context,
        'loyalty.earn_rule.updated',
        row.id,
        ruleEventData(row),
        diffFields(before, row, Object.keys(changes)),
      );
      return presentRule(row);
    }) satisfies OperationHandler<typeof loyaltyEarnRuleUpdate>,

    rulePreview: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      const { id, order_id: orderId, ...fields } = input;
      const saved = id ? await findRule(id) : null;
      if (saved?.is_system) {
        throw loyaltyError('LOYALTY_RULE_INVALID', 'id', { reason: 'system_rule' });
      }
      if (fields.rule_type !== 'purchase' && fields.rule_type !== 'first_order') {
        throw loyaltyError('LOYALTY_RULE_INVALID', 'rule_type', { reason: 'not_an_order_rule' });
      }
      const values = ruleValues(fields);
      validateRule(values);
      const now = new Date();
      const rule: RuleRow = {
        id: saved?.id ?? newId(),
        environment_id: environment.id,
        program_id: program.id,
        awarded_points_total: saved?.awarded_points_total ?? 0,
        awarded_count: saved?.awarded_count ?? 0,
        is_system: false,
        metadata: saved?.metadata ?? {},
        private_metadata: saved?.private_metadata ?? {},
        version: saved?.version ?? 1,
        created_at: saved?.created_at ?? now,
        updated_at: now,
        created_by_type: 'system',
        created_by_id: null,
        updated_by_type: 'system',
        updated_by_id: null,
        ...values,
        // A switched-off rule is previewed as if it were on.
        is_active: true,
      };
      const order = await invoke(handlers, orderGet, { id: orderId }, context);
      const facts = await earnFacts(handlers, context, program, order, deps, [rule]);
      const preview = await previewPurchase(program, order, facts, rule, now);
      if (!preview) throw loyaltyError('LOYALTY_RULE_INVALID', 'order_id', { reason: 'channel' });
      const { withRule, without, tier } = preview;
      const total = (entries: { points: number }[]) =>
        entries.reduce((sum, entry) => sum + entry.points, 0);
      const names = new Map(
        (
          await db
            .select({ id: schema.loyaltyEarnRule.id, name: schema.loyaltyEarnRule.name })
            .from(schema.loyaltyEarnRule)
            .where(eq(schema.loyaltyEarnRule.program_id, program.id))
        ).map((row) => [row.id, row.name]),
      );
      return {
        order_id: order.id,
        currency: order.currency,
        basis_total: (withRule.totalMinor / 100).toFixed(2),
        tier: tier
          ? { tier_id: encodePublicId('ltr', tier.id), multiplier: tier.earn_multiplier }
          : null,
        applies:
          withRule.rated.applied_rule_ids.includes(ler(rule.id)) ||
          withRule.entries.some((entry) => entry.rule?.id === rule.id),
        points: total(withRule.entries),
        points_without_rule: total(without.entries),
        entries: withRule.entries.map((entry) => {
          const previewed = entry.rule?.id === rule.id;
          return {
            rule_id: entry.rule && (!previewed || saved) ? ler(entry.rule.id) : null,
            name: previewed ? rule.name : (names.get(entry.rule?.id ?? '') ?? ''),
            points: entry.points,
            is_previewed: previewed,
            caps_applied: entry.caps,
          };
        }),
      };
    }) satisfies OperationHandler<typeof loyaltyEarnRulePreview>,

    ruleDelete: (async (input, context) => {
      const before = await findRule(input.id, true);
      if (before.is_system) {
        throw new ApiError({ code: 'DEPENDENCY', field: 'id', details: { reason: 'system_rule' } });
      }
      const [used] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.loyaltyPointsLedger)
        .where(eq(schema.loyaltyPointsLedger.earn_rule_id, before.id));
      if ((used?.n ?? 0) > 0) {
        const [row] = await db
          .update(schema.loyaltyEarnRule)
          .set({ is_active: false, version: before.version + 1, ...actor(context) })
          .where(eq(schema.loyaltyEarnRule.id, before.id))
          .returning();
        if (!row) throw notFound('id');
        await writeAudit(deps.audit, context, {
          operation: 'loyalty_earn_rule.delete',
          action: 'update',
          resource: { type: 'loyalty_earn_rule', id: row.id },
          before,
          after: row,
        });
        await emit(context, 'loyalty.earn_rule.updated', row.id, ruleEventData(row), {
          is_active: [before.is_active, false],
        });
        return { id: ler(row.id), deleted: false, is_active: false };
      }
      await db.delete(schema.loyaltyEarnRule).where(eq(schema.loyaltyEarnRule.id, before.id));
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_earn_rule.delete',
        action: 'delete',
        resource: { type: 'loyalty_earn_rule', id: before.id },
        before,
      });
      await emit(context, 'loyalty.earn_rule.deleted', before.id, ruleEventData(before));
      return { id: ler(before.id), deleted: true, is_active: false };
    }) satisfies OperationHandler<typeof loyaltyEarnRuleDelete>,
  };
}

/** The system purchase rule of a new program (§5.6 invariant); the rate stays on the channel. */
export async function createSystemRule(
  programId: string,
  context: OperationContext,
): Promise<void> {
  const by = {
    type: context.principal.actor.type as RuleRow['created_by_type'],
    id: context.principal.actor.id,
  };
  await db
    .insert(schema.loyaltyEarnRule)
    .values({
      id: newId(),
      program_id: programId,
      name: 'purchase',
      rule_type: 'purchase',
      award_mode: 'per_currency_unit',
      is_system: true,
      created_by_type: by.type,
      created_by_id: by.id,
      updated_by_type: by.type,
      updated_by_id: by.id,
    })
    .onConflictDoNothing();
}
