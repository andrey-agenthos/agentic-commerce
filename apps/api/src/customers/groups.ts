import {
  decodePublicId,
  encodePublicId,
  newRequestId,
  type CustomerGroup,
  type GroupRules,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql, type SQL } from '@commerce/db';
import { emit, notFound, type EventContext } from '../attributes/support.js';
import { CANDIDATES, compileRules } from './group-rules.js';
import { cus } from './present.js';

// F14 §8.5.2 group membership (slice F14.7): the incremental evaluation of changed customers, the
// full recompute of a rule-based group (§7.6), the expiry of time-boxed static memberships, and
// the pricing context F12/F13 read (BR-F14-39).

export const cgr = (id: string) => encodePublicId('cgr', id);
const iso = (date: Date | null) => (date === null ? null : new Date(date).toISOString());

export function presentGroup(row: schema.CustomerGroupRow): CustomerGroup {
  return {
    id: cgr(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    kind: row.kind,
    rules: (row.rules as GroupRules | null) ?? null,
    status: row.status,
    color: row.color,
    auto_assign_on_signup: row.auto_assign_on_signup,
    is_storefront_visible: row.is_storefront_visible,
    member_count: row.member_count,
    recompute_status: row.recompute_status,
    last_recomputed_at: iso(row.last_recomputed_at),
    last_recompute_error: row.last_recompute_error,
    rules_version: row.rules_version,
    metadata: row.metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** A group by `cgr_…` or slug. */
export async function findGroup(
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<schema.CustomerGroupRow> {
  const id = decodePublicId('cgr', ref);
  const query = db
    .select()
    .from(schema.customerGroup)
    .where(
      id === undefined
        ? sql`${schema.customerGroup.slug} = ${ref}`
        : sql`${schema.customerGroup.id} = ${id}`,
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'id');
  return row;
}

const uuids = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::uuid[]`;

export type MembershipChanges = Map<string, { added: Set<string>; removed: Set<string> }>;

export function recordChange(
  changes: MembershipChanges,
  customerId: string,
  groupId: string,
  kind: 'added' | 'removed',
): void {
  const entry = changes.get(customerId) ?? { added: new Set(), removed: new Set() };
  entry[kind].add(groupId);
  changes.set(customerId, entry);
}

/** BR-F14-37: one `customer.group_membership_changed` per customer. */
export async function emitMembershipChanges(
  context: EventContext,
  changes: MembershipChanges,
  source: string,
): Promise<void> {
  const actor = context.principal.actor;
  for (const [customerId, { added, removed }] of changes) {
    if (added.size === 0 && removed.size === 0) continue;
    const entries = [
      ...[...added].map((groupId) => ({ type: 'group_joined' as const, groupId })),
      ...[...removed].map((groupId) => ({ type: 'group_left' as const, groupId })),
    ];
    await db.insert(schema.customerEvent).values(
      entries.map((entry) => ({
        customer_id: customerId,
        type: entry.type,
        actor_type: actor.type as schema.CustomerEventRow['actor_type'],
        actor_id: actor.id,
        data: { group_id: cgr(entry.groupId), source },
      })),
    );
    await emit(context, 'customer.group_membership_changed', customerId, {
      customer_id: cus(customerId),
      added_group_ids: [...added].map(cgr),
      removed_group_ids: [...removed].map(cgr),
      source,
    });
  }
}

/** Re-counts the cached `member_count` of groups. */
export async function recount(groupIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(groupIds)];
  if (ids.length === 0) return;
  await db.execute(sql`
    update customer_group g
       set member_count = (select count(*)::int from customer_group_member m
                            where m.customer_group_id = g.id)
     where g.id = any(${uuids(ids)})`);
}

async function insertRuleMembers(
  group: schema.CustomerGroupRow,
  customerIds: readonly string[],
): Promise<void> {
  for (let i = 0; i < customerIds.length; i += 500) {
    const batch = customerIds.slice(i, i + 500);
    await db
      .insert(schema.customerGroupMember)
      .values(
        batch.map((customerId) => ({
          customer_group_id: group.id,
          customer_id: customerId,
          source: 'rule' as const,
          rules_version: group.rules_version,
          added_by_type: 'system' as const,
        })),
      )
      .onConflictDoNothing();
  }
}

async function deleteMembers(groupId: string, customerIds: readonly string[]): Promise<void> {
  for (let i = 0; i < customerIds.length; i += 500) {
    const batch = customerIds.slice(i, i + 500);
    await db.execute(sql`
      delete from customer_group_member
       where customer_group_id = ${groupId} and customer_id = any(${uuids(batch)})`);
  }
}

async function matching(predicate: SQL, only?: readonly string[]): Promise<string[]> {
  const found = await db.execute<{ id: string }>(sql`
    select c.id from customer c
     where ${CANDIDATES} and ${predicate}
       ${only ? sql`and c.id = any(${uuids(only)})` : sql``}`);
  return found.rows.map((row) => row.id);
}

/**
 * §8.5.2 incremental: re-evaluates the active rule-based groups for `customerIds` (after stats,
 * profile, tag or address changes) and applies the difference. Groups whose rules no longer
 * compile are left alone; their next full recompute fails visibly.
 */
export async function refreshMemberships(
  context: EventContext,
  customerIds: readonly string[],
  now: Date,
): Promise<MembershipChanges> {
  const changes: MembershipChanges = new Map();
  if (customerIds.length === 0) return changes;
  const groups = await db
    .select()
    .from(schema.customerGroup)
    .where(
      sql`${schema.customerGroup.kind} = 'rule_based' and ${schema.customerGroup.status} = 'active'`,
    );
  const touched: string[] = [];
  for (const group of groups) {
    let predicate: SQL;
    try {
      predicate = (await compileRules(group.rules as GroupRules, now)).predicate;
    } catch {
      continue;
    }
    const inNow = new Set(await matching(predicate, customerIds));
    const current = await db.execute<{ customer_id: string }>(sql`
      select customer_id from customer_group_member
       where customer_group_id = ${group.id} and customer_id = any(${uuids(customerIds)})`);
    const before = new Set(current.rows.map((row) => row.customer_id));
    const added = [...inNow].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !inNow.has(id));
    if (added.length === 0 && removed.length === 0) continue;
    await insertRuleMembers(group, added);
    await deleteMembers(group.id, removed);
    for (const id of added) recordChange(changes, id, group.id, 'added');
    for (const id of removed) recordChange(changes, id, group.id, 'removed');
    touched.push(group.id);
  }
  await recount(touched);
  await emitMembershipChanges(context, changes, 'rule');
  return changes;
}

/** Static groups with `auto_assign_on_signup` take a newly registered customer (§5.7). */
export async function assignSignupGroups(context: EventContext, customerId: string): Promise<void> {
  const inserted = await db.execute<{ customer_group_id: string }>(sql`
    insert into customer_group_member (customer_group_id, customer_id, source, added_by_type)
    select g.id, ${customerId}, 'signup_default', 'system' from customer_group g
     where g.kind = 'static' and g.status = 'active' and g.auto_assign_on_signup
    on conflict do nothing
    returning customer_group_id`);
  const changes: MembershipChanges = new Map();
  for (const row of inserted.rows)
    recordChange(changes, customerId, row.customer_group_id, 'added');
  await recount(inserted.rows.map((row) => row.customer_group_id));
  await emitMembershipChanges(context, changes, 'signup_default');
}

/** §8.5.2 full recompute of one rule-based group; returns how many customers changed. */
export async function recomputeGroup(
  context: EventContext,
  groupId: string,
  now: Date,
): Promise<number> {
  const [group] = await db
    .select()
    .from(schema.customerGroup)
    .where(sql`${schema.customerGroup.id} = ${groupId}`)
    .for('update');
  if (!group || group.kind !== 'rule_based') return 0;
  const { predicate } = await compileRules(group.rules as GroupRules, now);
  const inNow = new Set(await matching(predicate));
  const current = await db.execute<{ customer_id: string; rules_version: number | null }>(sql`
    select customer_id, rules_version from customer_group_member where customer_group_id = ${groupId}`);
  const before = new Set(current.rows.map((row) => row.customer_id));
  const added = [...inNow].filter((id) => !before.has(id));
  const removed = [...before].filter((id) => !inNow.has(id));
  await insertRuleMembers(group, added);
  await deleteMembers(groupId, removed);
  await db.execute(sql`
    update customer_group_member set rules_version = ${group.rules_version}
     where customer_group_id = ${groupId} and rules_version is distinct from ${group.rules_version}`);
  const changes: MembershipChanges = new Map();
  for (const id of added) recordChange(changes, id, groupId, 'added');
  for (const id of removed) recordChange(changes, id, groupId, 'removed');
  await db.execute(sql`
    update customer_group
       set member_count = ${inNow.size}, recompute_status = 'idle', recompute_attempts = 0,
           recompute_due_at = null, last_recomputed_at = ${now}, last_recompute_error = null
     where id = ${groupId}`);
  await emitMembershipChanges(context, changes, 'rule');
  return changes.size;
}

/** §7.6 retry backoff after a failed recompute: 1, 5, then 30 minutes; then it waits for staff. */
const BACKOFF_MINUTES = [1, 5, 30];

async function markFailed(groupId: string, error: unknown, now: Date): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  await db.execute(sql`
    update customer_group
       set recompute_status = 'failed', recompute_attempts = recompute_attempts + 1,
           last_recompute_error = ${message},
           recompute_due_at = case recompute_attempts
             ${sql.join(
               BACKOFF_MINUTES.map(
                 (minutes, attempt) =>
                   sql`when ${attempt} then ${new Date(now.getTime() + minutes * 60_000)}::timestamptz`,
               ),
               sql` `,
             )}
             else null end
     where id = ${groupId}`);
}

/** Removes static memberships past `valid_until` (§5.8). */
export async function expireMemberships(context: EventContext, now: Date): Promise<number> {
  const removed = await db.execute<{ customer_group_id: string; customer_id: string }>(sql`
    delete from customer_group_member where valid_until is not null and valid_until <= ${now}
    returning customer_group_id, customer_id`);
  const changes: MembershipChanges = new Map();
  for (const row of removed.rows) {
    recordChange(changes, row.customer_id, row.customer_group_id, 'removed');
  }
  await recount(removed.rows.map((row) => row.customer_group_id));
  await emitMembershipChanges(context, changes, 'expiry');
  return removed.rows.length;
}

export const GROUPS_JOB = 'customers.groups';

const systemContext = (): EventContext => ({
  requestId: newRequestId(),
  principal: { actor: { type: 'system', id: null } },
});
const NIGHTLY_MS = 24 * 60 * 60 * 1000;

type Scope = { environment_id: string; organization_id: string; id: string | null };

/**
 * The minute tick: due recomputes (queued, failed with the backoff elapsed, or rule-based groups
 * not recomputed for 24 h — time-relative rules) and expired static memberships, each in the
 * environment's own scope; a failure is recorded on the group in a transaction of its own.
 */
export async function groupsTick(now: () => Date = () => new Date()): Promise<number> {
  const at = now();
  const stale = new Date(at.getTime() - NIGHTLY_MS);
  const due = await runCrossEnv('customer_group_scan', async () => {
    const groups = await db.execute<Scope>(sql`
      select g.id, g.environment_id, e.organization_id
        from customer_group g join environment e on e.id = g.environment_id
       where g.kind = 'rule_based' and g.status = 'active'
         and (g.recompute_status = 'queued'
              or (g.recompute_status = 'failed' and g.recompute_due_at <= ${at})
              or (g.recompute_status = 'idle'
                  and (g.last_recomputed_at is null or g.last_recomputed_at < ${stale})))
       order by g.updated_at`);
    const expired = await db.execute<Scope>(sql`
      select distinct m.environment_id, e.organization_id, null::uuid as id
        from customer_group_member m join environment e on e.id = m.environment_id
       where m.valid_until is not null and m.valid_until <= ${at}`);
    return [...groups.rows, ...expired.rows];
  });
  let changed = 0;
  for (const item of due) {
    const scope = {
      kind: 'environment' as const,
      organizationId: item.organization_id,
      environmentId: item.environment_id,
    };
    const groupId = item.id;
    if (groupId === null) {
      changed += await runInScope(scope, () => expireMemberships(systemContext(), at));
      continue;
    }
    try {
      changed += await runInScope(scope, async () => {
        await db.execute(
          sql`update customer_group set recompute_status = 'running' where id = ${groupId}`,
        );
        return recomputeGroup(systemContext(), groupId, at);
      });
    } catch (error) {
      await runInScope(scope, () => markFailed(groupId, error, at));
    }
  }
  return changed;
}

/**
 * F14 `customer.resolve_pricing_context` (§2.3, BR-F14-39) for F12: the active groups of a
 * customer whose membership has not expired. Raw ids, read in the caller's environment scope.
 */
export class CustomerGroupPricingContext {
  async groupsOf(customerId: string): Promise<string[]> {
    const found = await db.execute<{ id: string }>(sql`
      select g.id from customer_group_member m join customer_group g on g.id = m.customer_group_id
       where m.customer_id = ${customerId} and g.status = 'active'
         and (m.valid_until is null or m.valid_until > now())`);
    return found.rows.map((row) => row.id);
  }
}

/** F12's assignee check: which raw group ids do not exist in the environment. */
export class CustomerGroupDirectoryOfF14 {
  async missing(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const found = await db.execute<{ id: string }>(
      sql`select id from customer_group where id = any(${uuids(ids)})`,
    );
    const known = new Set(found.rows.map((row) => row.id));
    return ids.filter((id) => !known.has(id));
  }
}
