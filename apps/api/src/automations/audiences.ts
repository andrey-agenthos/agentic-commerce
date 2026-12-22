// F19 audiences (slice F19.5 part 1, §5.8, §8.4). A definition is compiled on demand: every
// condition becomes a set of customers, asked of whoever owns the data (03 C-28: F14 rules, F18
// purchases; F19's own consent and messages), and the sets are combined with "all" or "any".
// Every function runs inside the caller's environment scope.
import {
  decodePublicId,
  encodePublicId,
  type AudienceDefinition,
  type AudienceLeaf,
  type AudienceNode,
  type GroupRules,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { invalid, notFound } from '../attributes/support.js';
import { matchCustomerRules } from '../customers/match-rules.js';
import { customersByPurchase } from '../orders/purchases.js';

const DAY_MS = 86_400_000;
const UNIT_DAYS = { day: 1, week: 7, month: 30 } as const;
/** A baseline older than this is taken anew: its differences are not news any more. */
const BASELINE_MAX_AGE_MS = 3 * DAY_MS;

type Set_ = ReadonlySet<string>;
type Days = { amount: number; unit: keyof typeof UNIT_DAYS };
type Scope = { customerIds?: readonly string[]; now: Date };

const daysOf = (value: Days) => value.amount * UNIT_DAYS[value.unit];
const bad = (reason: string) => invalid('definition', reason);

function asDays(value: unknown): Days {
  if (typeof value === 'object' && value !== null && 'unit' in value) return value as Days;
  throw bad('expected_period');
}
function asNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  throw bad('expected_number');
}

type Rule = { field: string; op: string; value?: unknown };
const has = (field: string): Rule => ({ field, op: 'is_not_null' });

/** A condition about F14 data, written as customer-group rules (F14 §8.5.1). */
function groupRulesOf(leaf: AudienceLeaf): GroupRules {
  const all = (...conditions: Rule[]) => ({ match: 'all', conditions }) as unknown as GroupRules;
  switch (leaf.type) {
    case 'order_aggregate': {
      const { metric, operator, value } = leaf;
      if (metric === 'orders_count') {
        return all({ field: 'orders_count', op: operator, value: asNumber(value) });
      }
      if (metric === 'total_spent' || metric === 'aov') {
        const money = typeof value === 'object' && 'currency' in value ? value : null;
        if (metric === 'aov') {
          return all({ field: 'aov', op: operator, value: money?.amount ?? asNumber(value) });
        }
        return money
          ? all({ field: 'spent', op: operator, value: money })
          : all({ field: 'ltv', op: operator, value: asNumber(value) });
      }
      if (metric === 'days_since_last_order') {
        // "At least N days ago" is an order that exists and is older than N days.
        const days = asNumber(value);
        return operator === 'gte' || operator === 'gt'
          ? all(has('last_order_at'), {
              field: 'last_order_at',
              op: 'not_within_last_days',
              value: days,
            })
          : all({ field: 'last_order_at', op: 'within_last_days', value: days });
      }
      const days = daysOf(asDays(value));
      return operator === 'not_within_last'
        ? all(has(metric), { field: metric, op: 'not_within_last_days', value: days })
        : all({ field: metric, op: 'within_last_days', value: days });
    }
    case 'attribute': {
      if (leaf.attribute === 'customer.created_at') {
        const op =
          leaf.operator === 'not_within_last' ? 'not_within_last_days' : 'within_last_days';
        return all({ field: 'created_at', op, value: daysOf(asDays(leaf.value)) });
      }
      const field = leaf.attribute === 'customer.locale' ? 'locale' : 'tags';
      return all({ field, op: leaf.operator, value: leaf.value });
    }
    case 'geography': {
      const field = leaf.field === 'postal_code' ? 'postal_code_prefix' : leaf.field;
      return all({ field, op: leaf.operator, value: leaf.value });
    }
    case 'customer_group':
      return all({ field: 'member_of_group', op: leaf.operator, value: leaf.value });
    case 'consent':
    case 'context':
    case 'message_activity':
    case 'product_affinity':
      throw bad('not_a_customer_rule');
  }
}

const intersect = (a: Set_, b: Set_): Set_ => new Set([...a].filter((id) => b.has(id)));
const subtract = (a: Set_, b: Set_): Set_ => new Set([...a].filter((id) => !b.has(id)));
const union = (sets: Set_[]): Set_ => new Set(sets.flatMap((set) => [...set]));

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
const restrict = (column: string, scope: Scope) =>
  scope.customerIds === undefined
    ? sql`true`
    : sql`${sql.raw(column)} = any(${uuids(scope.customerIds)})`;

async function ids(query: ReturnType<typeof sql>): Promise<Set_> {
  const found = await db.execute<{ id: string }>(query);
  return new Set(found.rows.map((row) => row.id));
}

async function consentSet(
  leaf: Extract<AudienceLeaf, { type: 'consent' }>,
  scope: Scope,
): Promise<Set_> {
  if (leaf.status === 'reachable') return reachableByEmail(scope);
  const status = leaf.status === 'pending_confirmation' ? 'pending_confirmation' : leaf.status;
  const topic = leaf.topic_key
    ? sql`m.topic_id = (select t.id from subscription_topic t where t.key = ${leaf.topic_key})`
    : sql`m.topic_id is null`;
  return ids(sql`
    select m.customer_id::text as id from messaging_consent m
     where m.channel = 'email' and m.status = ${status} and ${topic}
       and ${restrict('m.customer_id', scope)}`);
}

/** Agreed to marketing email (BR-F19-72) and the agreed address is not blocked. */
function reachableByEmail(scope: Scope): Promise<Set_> {
  return ids(sql`
    select m.customer_id::text as id from messaging_consent m
     where m.channel = 'email' and m.topic_id is null and m.status = 'subscribed'
       and ${restrict('m.customer_id', scope)}
       and not exists (
         select 1 from suppression_entry s
          where s.channel = 'email' and s.is_active and s.address_hash = m.address_hash
            and (s.expires_at is null or s.expires_at > ${scope.now}))`);
}

const ACTIVITY_COLUMNS = {
  received: 'sent_at',
  opened_human: 'first_human_opened_at',
  clicked: 'first_clicked_at',
  bounced: 'bounced_at',
  unsubscribed: 'unsubscribed_at',
} as const;

async function leafSet(leaf: AudienceLeaf, universe: Set_, scope: Scope): Promise<Set_> {
  switch (leaf.type) {
    case 'consent':
      return consentSet(leaf, scope);
    case 'message_activity': {
      const column = sql.raw(`msg.${ACTIVITY_COLUMNS[leaf.action]}`);
      const since =
        leaf.window.type === 'relative'
          ? sql`${column} >= ${new Date(scope.now.getTime() - daysOf(leaf.window.last) * DAY_MS)}`
          : sql`${column} is not null`;
      const did = await ids(sql`
        select distinct msg.customer_id::text as id from message msg
         where msg.channel = 'email' and not msg.is_test and msg.customer_id is not null
           and ${since} and ${restrict('msg.customer_id', scope)}`);
      return leaf.performed ? did : subtract(universe, did);
    }
    case 'product_affinity': {
      const prefix = { product: 'prd', variant: 'var', category: 'cat' }[leaf.target.kind];
      const targets = leaf.target.ids.map((ref) => {
        const id = decodePublicId(prefix, ref);
        if (id === undefined) throw bad('invalid_id');
        return id;
      });
      const window = leaf.window;
      const counts = await customersByPurchase(
        {
          kind: leaf.target.kind,
          ids: targets,
          includeDescendants: leaf.target.include_descendants ?? true,
        },
        {
          since:
            window?.type === 'relative'
              ? new Date(scope.now.getTime() - daysOf(window.last) * DAY_MS)
              : null,
          ...(scope.customerIds ? { customerIds: scope.customerIds } : {}),
        },
      );
      const count = leaf.count ?? { operator: 'gte', value: 1 };
      if (count.value === 0) {
        return count.operator === 'eq' ? subtract(universe, new Set(counts.keys())) : universe;
      }
      return new Set(
        [...counts]
          .filter(([, orders]) =>
            count.operator === 'eq' ? orders === count.value : orders >= count.value,
          )
          .map(([id]) => id),
      );
    }
    case 'context':
      throw bad('context_is_not_an_audience_condition');
    case 'attribute':
    case 'customer_group':
    case 'geography':
    case 'order_aggregate':
      return new Set(
        await matchCustomerRules(groupRulesOf(leaf), {
          now: scope.now,
          ...(scope.customerIds ? { customerIds: scope.customerIds } : {}),
        }),
      );
  }
}

async function nodeSet(node: AudienceNode, universe: Set_, scope: Scope): Promise<Set_> {
  if (node.type !== 'group') return intersect(await leafSet(node, universe, scope), universe);
  return combine(node.op, node.conditions, universe, scope);
}

async function combine(
  op: 'and' | 'or',
  nodes: readonly AudienceNode[],
  universe: Set_,
  scope: Scope,
): Promise<Set_> {
  // A rule with no condition picks everyone.
  if (nodes.length === 0) return universe;
  const sets: Set_[] = [];
  for (const node of nodes) sets.push(await nodeSet(node, universe, scope));
  return op === 'or' ? union(sets) : sets.reduce(intersect, universe);
}

/** The customers (raw uuids) a definition picks now, among `customerIds` when given. */
export async function evaluateAudience(
  definition: AudienceDefinition,
  scope: Scope,
): Promise<Set_> {
  const universe = new Set(
    await matchCustomerRules(null, {
      now: scope.now,
      ...(scope.customerIds ? { customerIds: scope.customerIds } : {}),
    }),
  );
  return combine(definition.root.op, definition.root.conditions, universe, scope);
}

export async function countDefinition(definition: AudienceDefinition, now: Date) {
  const members = await evaluateAudience(definition, { now });
  const reachable = intersect(members, await reachableByEmail({ now }));
  return { members, count: members.size, reachableEmail: reachable.size };
}

// ---------------------------------------------------------------------------------------------
// What the automation engine uses (F19.14)

async function definitionOf(
  environmentId: string,
  segmentId: string,
): Promise<AudienceDefinition | null> {
  const found = await db.execute<{ definition: AudienceDefinition }>(sql`
    select definition from segment
     where environment_id = ${environmentId}::uuid and id = ${segmentId}::uuid
       and archived_at is null`);
  return found.rows[0]?.definition ?? null;
}

/** "Does this customer match now": false for an unknown or deleted audience. */
export async function customerMatchesAudience(
  environmentId: string,
  segmentId: string,
  customerId: string,
  now = new Date(),
): Promise<boolean> {
  const definition = await definitionOf(environmentId, segmentId);
  if (!definition) return false;
  const matched = await evaluateAudience(definition, { now, customerIds: [customerId] });
  return matched.has(customerId);
}

/** Everyone in the audience now, for "include the customers who already match" at publish. */
export async function listAudienceCustomerIds(
  environmentId: string,
  segmentId: string,
  now = new Date(),
): Promise<string[]> {
  const definition = await definitionOf(environmentId, segmentId);
  if (!definition) throw notFound('segment_id');
  return [...(await evaluateAudience(definition, { now }))];
}

export async function countAudience(environmentId: string, segmentId: string, now = new Date()) {
  const definition = await definitionOf(environmentId, segmentId);
  if (!definition) throw notFound('segment_id');
  const { count, reachableEmail } = await countDefinition(definition, now);
  return { count, reachableEmail };
}

// ---------------------------------------------------------------------------------------------
// The daily comparison

/** Which audiences a live automation starts from. The engine (F19.14) binds the real answer. */
export interface AudienceUsage {
  startingAudienceIds(environmentId: string): Promise<string[]>;
}

export class LateBoundAudienceUsage implements AudienceUsage {
  #target: AudienceUsage | undefined;
  bind(target: AudienceUsage): void {
    this.#target ??= target;
  }
  startingAudienceIds(environmentId: string): Promise<string[]> {
    return this.#target ? this.#target.startingAudienceIds(environmentId) : Promise.resolve([]);
  }
}

/**
 * Counts every audience of the environment and, for those that start an automation, compares who
 * matches with the last comparison and publishes `segment.entered` / `segment.exited`. The first
 * comparison (of a new, edited or long unused audience) publishes nothing (BR-F19-25).
 */
export async function compareAudiences(
  environmentId: string,
  usage: AudienceUsage,
  now: Date,
): Promise<{ entered: number; exited: number }> {
  const starting = new Set(await usage.startingAudienceIds(environmentId));
  const segments = await db.execute<{
    id: string;
    definition: AudienceDefinition;
    compared_at: string | null;
  }>(sql`
    select id::text as id, definition, compared_at::text as compared_at from segment
     where environment_id = ${environmentId}::uuid and archived_at is null
     order by id`);
  let entered = 0;
  let exited = 0;
  for (const segment of segments.rows) {
    const { members, count, reachableEmail } = await countDefinition(segment.definition, now);
    await db.execute(sql`
      update segment set member_count = ${count},
             member_count_reachable_email = ${reachableEmail}, counted_at = ${now}
       where id = ${segment.id}::uuid`);
    if (!starting.has(segment.id)) continue;
    const announce =
      segment.compared_at !== null &&
      now.getTime() - new Date(segment.compared_at).getTime() <= BASELINE_MAX_AGE_MS;
    const current = await ids(sql`
      select customer_id::text as id from segment_membership
       where segment_id = ${segment.id}::uuid and exited_at is null`);
    const added = [...subtract(members, current)];
    const removed = [...subtract(current, members)];
    for (let start = 0; start < added.length; start += 1000) {
      const batch = added.slice(start, start + 1000);
      await db.insert(schema.segmentMembership).values(
        batch.map((customerId) => ({
          environment_id: environmentId,
          segment_id: segment.id,
          customer_id: customerId,
          entered_at: now,
          created_by_type: 'system' as const,
        })),
      );
    }
    if (removed.length > 0) {
      await db.execute(sql`
        update segment_membership set exited_at = ${now}
         where segment_id = ${segment.id}::uuid and exited_at is null
           and customer_id = any(${uuids(removed)})`);
    }
    await db.execute(sql`
      update segment set compared_at = ${now} where id = ${segment.id}::uuid`);
    if (!announce) continue;
    for (const [type, customers] of [
      ['segment.entered', added],
      ['segment.exited', removed],
    ] as const) {
      for (const customerId of customers) {
        await emitEvent({
          type,
          subject: { id: segment.id },
          data: {
            segment_id: encodePublicId('seg', segment.id),
            customer_id: encodePublicId('cus', customerId),
          },
          actor: { type: 'system', id: null },
          occurredAt: now,
        });
      }
    }
    entered += added.length;
    exited += removed.length;
  }
  return { entered, exited };
}

export const AUDIENCE_COMPARE_JOB = 'automations.audience_compare';

/** The daily run over every environment that has audiences. */
export async function audienceCompareTick(usage: AudienceUsage, now: Date): Promise<number> {
  const environments = await runCrossEnv('audience_daily_comparison', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct s.environment_id, e.organization_id
        from segment s join environment e on e.id = s.environment_id
       where s.archived_at is null`);
    return found.rows;
  });
  let changes = 0;
  for (const item of environments) {
    const result = await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      () => compareAudiences(item.environment_id, usage, now),
    );
    changes += result.entered + result.exited;
  }
  return changes;
}
