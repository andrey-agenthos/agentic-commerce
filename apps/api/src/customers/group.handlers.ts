import {
  ApiError,
  MAX_CUSTOMER_GROUPS,
  MAX_GROUPS_PER_CUSTOMER,
  assertExpectedVersion,
  customerError,
  decodePublicId,
  resolveList,
  slugify,
  type customerGroupAddMembers,
  type customerGroupArchive,
  type customerGroupCreate,
  type customerGroupDelete,
  type customerGroupGet,
  type customerGroupList,
  type customerGroupMembers,
  type customerGroupPreviewRules,
  type customerGroupRecompute,
  type customerGroupRemoveMembers,
  type customerGroupUnarchive,
  type customerGroupUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { CANDIDATES, compileRules } from './group-rules.js';
import {
  emitMembershipChanges,
  findGroup,
  presentGroup,
  recordChange,
  recount,
  type MembershipChanges,
} from './groups.js';
import { actorColumns, uniqueViolation } from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { presentCustomers } from './present.js';

// F14 §9.3 customer groups (slice F14.7): CRUD, static members, rules preview and recompute.
// Membership of rule-based groups is computed only (BR-F14-35); a rules change queues a full
// recompute that the `customers.groups` job runs (§7.6).

type GroupRow = schema.CustomerGroupRow;

const GROUP_FIELDS = [
  'name',
  'slug',
  'description',
  'status',
  'color',
  'auto_assign_on_signup',
  'is_storefront_visible',
  'rules',
  'rules_version',
  'metadata',
] as const;

function checkedSlug(slug: string, field: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100) {
    throw invalid(field, 'invalid_slug');
  }
  return slug;
}

async function assertFree(
  name: string | undefined,
  slug: string | undefined,
  ignoreId?: string,
): Promise<void> {
  const others = ignoreId ? sql`and id <> ${ignoreId}` : sql``;
  if (name !== undefined) {
    const found = await db.execute(
      sql`select 1 from customer_group where lower(name) = lower(${name}) ${others} limit 1`,
    );
    if (found.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });
  }
  if (slug !== undefined) {
    const found = await db.execute(
      sql`select 1 from customer_group where slug = ${slug} ${others} limit 1`,
    );
    if (found.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
  }
}

function groupUnique(error: unknown): unknown {
  const mapped = uniqueViolation(error, 'slug');
  if (!(mapped instanceof ApiError)) return mapped;
  const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
  return new ApiError({
    code: 'UNIQUE',
    field: text.includes('ux_customer_group_name') ? 'name' : 'slug',
  });
}

/** Customer ids (`cus_…`) as raw uuids; unknown shapes are left out and counted as skipped. */
function rawCustomerIds(refs: readonly string[]): string[] {
  return [
    ...new Set(
      refs.flatMap((ref) => {
        const id = decodePublicId('cus', ref);
        return id === undefined ? [] : [id];
      }),
    ),
  ];
}

const uuids = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::uuid[]`;

const MEMBER_SORT: SortColumns = { id: sql`m.customer_id`, added_at: sql`m.added_at` };

export function groupHandlers(deps: CustomerDependencies) {
  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    row: GroupRow,
    before?: GroupRow | null,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'customer_group', id: row.id, display: row.name },
      ...(before !== undefined ? { before } : {}),
      ...(action === 'delete' ? { after: null } : { after: row }),
      ...(extra ? { context: extra } : {}),
    });
  }

  async function changed(
    context: OperationContext,
    operation: string,
    before: GroupRow,
    row: GroupRow,
  ) {
    const changes: Record<string, [unknown, unknown]> = {};
    for (const field of GROUP_FIELDS) {
      const a = JSON.stringify(before[field] ?? null);
      const b = JSON.stringify(row[field] ?? null);
      if (a !== b) changes[field] = [before[field] ?? null, row[field] ?? null];
    }
    await emit(context, 'customer_group.updated', row.id, presentGroup(row), changes);
    await audit(context, operation, 'update', row, before);
  }

  async function setStatus(
    context: OperationContext,
    ref: string,
    status: 'active' | 'archived',
    operation: string,
  ) {
    environmentOf(context);
    const before = await findGroup(ref, { lock: true });
    if (before.status === status) return presentGroup(before);
    const [row] = await db
      .update(schema.customerGroup)
      .set({
        status,
        version: before.version + 1,
        ...actorColumns(context),
        // An unarchived rule-based group catches up with what changed while it was ignored.
        ...(status === 'active' && before.kind === 'rule_based'
          ? { recompute_status: 'queued' as const }
          : {}),
      })
      .where(sql`${schema.customerGroup.id} = ${before.id}`)
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await changed(context, operation, before, row);
    return presentGroup(row);
  }

  return {
    list: (async (input, context) => {
      environmentOf(context);
      const list = resolveList(input, {
        sortable: ['name', 'created_at', 'member_count'],
        defaultSort: [{ field: 'name', direction: 'asc' }],
      });
      const columns: SortColumns = {
        id: sql`id`,
        name: sql`lower(name)`,
        created_at: sql`created_at`,
        member_count: sql`member_count`,
      };
      const cursorQuery = {
        op: 'customer_group.list',
        search: list.search,
        filter: [input.kind ?? null, input.status ?? null],
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${list.search.replace(/[%_\\]/g, '')}%`} or slug ilike ${`%${list.search.replace(/[%_\\]/g, '')}%`})`
        : sql`true`;
      const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
        select id, lower(name) as name, created_at, member_count from customer_group
         where ${input.kind ? sql`kind = ${input.kind}` : sql`true`}
           and ${input.status ? sql`status = ${input.status}` : sql`true`}
           and ${search}
           and ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
         order by ${orderBy(list.sort, columns)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows = ids.length
        ? await db
            .select()
            .from(schema.customerGroup)
            .where(sql`${schema.customerGroup.id} = any(${uuids(ids)})`)
        : [];
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentGroup(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof customerGroupList>,

    get: (async (input, context) => {
      environmentOf(context);
      return presentGroup(await findGroup(input.id));
    }) satisfies OperationHandler<typeof customerGroupGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const kind = input.kind ?? 'static';
      const name = input.name.trim();
      if (name.length === 0) throw invalid('name', 'required');
      const slug = checkedSlug(input.slug ?? slugify(name), 'slug');
      if (kind === 'rule_based' && input.rules === undefined) {
        throw new ApiError({ code: 'REQUIRED', field: 'rules' });
      }
      if (kind === 'static' && input.rules !== undefined) {
        throw invalid('rules', 'static_group_has_no_rules');
      }
      if (kind === 'rule_based' && input.auto_assign_on_signup) {
        throw invalid('auto_assign_on_signup', 'static_only');
      }
      if (input.rules) await compileRules(input.rules, deps.now());
      const counted = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from customer_group`,
      );
      if ((counted.rows[0]?.n ?? 0) >= MAX_CUSTOMER_GROUPS) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: MAX_CUSTOMER_GROUPS, resource: 'customer_group' },
        });
      }
      await assertFree(name, slug);
      const actor = context.principal.actor;
      let row: GroupRow | undefined;
      try {
        [row] = await db
          .insert(schema.customerGroup)
          .values({
            environment_id: environment.id,
            name,
            slug,
            description: input.description ?? null,
            kind,
            rules: (input.rules as Record<string, unknown> | undefined) ?? null,
            color: input.color ?? null,
            auto_assign_on_signup: input.auto_assign_on_signup ?? false,
            is_storefront_visible: input.is_storefront_visible ?? false,
            recompute_status: kind === 'rule_based' ? 'queued' : 'idle',
            metadata: input.metadata ?? {},
            created_by_type: actor.type,
            created_by_id: actor.id,
            ...actorColumns(context),
          })
          .returning();
      } catch (error) {
        throw groupUnique(error);
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await emit(context, 'customer_group.created', row.id, presentGroup(row));
      await audit(context, 'customer_group.create', 'create', row, null);
      return presentGroup(row);
    }) satisfies OperationHandler<typeof customerGroupCreate>,

    update: (async (input, context) => {
      environmentOf(context);
      const before = await findGroup(input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const next: Partial<typeof schema.customerGroup.$inferInsert> = {};
      if (input.name !== undefined) {
        const name = input.name.trim();
        if (name.length === 0) throw invalid('name', 'required');
        if (name !== before.name) next.name = name;
      }
      if (input.slug !== undefined && input.slug !== before.slug) {
        next.slug = checkedSlug(input.slug, 'slug');
      }
      if (input.description !== undefined) next.description = input.description;
      if (input.color !== undefined) next.color = input.color;
      if (input.is_storefront_visible !== undefined) {
        next.is_storefront_visible = input.is_storefront_visible;
      }
      if (input.metadata !== undefined) next.metadata = input.metadata;
      if (input.auto_assign_on_signup !== undefined) {
        if (input.auto_assign_on_signup && before.kind !== 'static') {
          throw invalid('auto_assign_on_signup', 'static_only');
        }
        next.auto_assign_on_signup = input.auto_assign_on_signup;
      }
      if (input.rules !== undefined) {
        if (before.kind !== 'rule_based') throw invalid('rules', 'static_group_has_no_rules');
        await compileRules(input.rules, deps.now());
        if (JSON.stringify(input.rules) !== JSON.stringify(before.rules)) {
          next.rules = input.rules;
          next.rules_version = before.rules_version + 1;
          next.recompute_status = 'queued';
          next.recompute_attempts = 0;
          next.recompute_due_at = null;
        }
      }
      if (Object.keys(next).length === 0) return presentGroup(before);
      await assertFree(next.name, next.slug, before.id);
      let row: GroupRow | undefined;
      try {
        [row] = await db
          .update(schema.customerGroup)
          .set({ ...next, version: before.version + 1, ...actorColumns(context) })
          .where(sql`${schema.customerGroup.id} = ${before.id}`)
          .returning();
      } catch (error) {
        throw groupUnique(error);
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await changed(context, 'customer_group.update', before, row);
      return presentGroup(row);
    }) satisfies OperationHandler<typeof customerGroupUpdate>,

    archive: (async (input, context) =>
      setStatus(
        context,
        input.id,
        'archived',
        'customer_group.archive',
      )) satisfies OperationHandler<typeof customerGroupArchive>,

    unarchive: (async (input, context) =>
      setStatus(
        context,
        input.id,
        'active',
        'customer_group.unarchive',
      )) satisfies OperationHandler<typeof customerGroupUnarchive>,

    delete: (async (input, context) => {
      environmentOf(context);
      const group = await findGroup(input.id, { lock: true });
      const priceLists = await deps.groupReferences.countOf(group.id);
      let detached = 0;
      if (priceLists > 0) {
        if (!input.force) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: { blockers: [{ type: 'price_list', count: priceLists }] },
          });
        }
        const required = ['price_lists:write', 'discounts:write'];
        const missing = required.filter((p) => !context.principal.permissions.has(p));
        if (missing.length > 0) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            details: { required: missing, reason: 'force_delete_referenced_group' },
          });
        }
        detached = await deps.groupReferences.detach(context, group.id);
      }
      const members = await db.execute<{ customer_id: string }>(sql`
        delete from customer_group_member where customer_group_id = ${group.id}
        returning customer_id`);
      await db.delete(schema.customerGroup).where(sql`${schema.customerGroup.id} = ${group.id}`);
      const changes: MembershipChanges = new Map();
      for (const member of members.rows)
        recordChange(changes, member.customer_id, group.id, 'removed');
      await emitMembershipChanges(context, changes, 'group_deleted');
      await emit(context, 'customer_group.deleted', group.id, presentGroup(group));
      await audit(context, 'customer_group.delete', 'delete', group, group, {
        members_removed: members.rows.length,
        ...(detached > 0 ? { price_list_assignments_removed: detached } : {}),
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof customerGroupDelete>,

    addMembers: (async (input, context) => {
      environmentOf(context);
      const group = await findGroup(input.id, { lock: true });
      if (group.kind === 'rule_based') throw customerError('GROUP_IS_RULE_BASED', 'id');
      const until = input.valid_until ? new Date(input.valid_until) : null;
      if (until && until.getTime() <= deps.now().getTime()) {
        throw invalid('valid_until', 'in_the_past');
      }
      const ids = rawCustomerIds(input.customer_ids);
      const actor = context.principal.actor;
      const inserted =
        ids.length === 0
          ? { rows: [] as { customer_id: string }[] }
          : await db.execute<{ customer_id: string }>(sql`
        insert into customer_group_member
          (customer_group_id, customer_id, source, valid_until, added_by_type, added_by_id)
        select ${group.id}, c.id, ${context.principal.actor.type === 'api_key' ? 'api' : 'manual'},
               ${until}, ${actor.type}, ${actor.id}
          from customer c
         where c.id = any(${uuids(ids)}) and c.status in ('active','disabled')
           and (select count(*) from customer_group_member o where o.customer_id = c.id)
               < ${MAX_GROUPS_PER_CUSTOMER}
        on conflict do nothing
        returning customer_id`);
      const changes: MembershipChanges = new Map();
      for (const row of inserted.rows) recordChange(changes, row.customer_id, group.id, 'added');
      await recount([group.id]);
      await emitMembershipChanges(context, changes, 'manual');
      await audit(context, 'customer_group.add_members', 'execute', group, undefined, {
        added: inserted.rows.length,
        customer_ids: inserted.rows.map((row) => row.customer_id),
      });
      return {
        added: inserted.rows.length,
        skipped: input.customer_ids.length - inserted.rows.length,
      };
    }) satisfies OperationHandler<typeof customerGroupAddMembers>,

    removeMembers: (async (input, context) => {
      environmentOf(context);
      const group = await findGroup(input.id, { lock: true });
      if (group.kind === 'rule_based') throw customerError('GROUP_IS_RULE_BASED', 'id');
      const ids = rawCustomerIds(input.customer_ids);
      const removed =
        ids.length === 0
          ? { rows: [] as { customer_id: string }[] }
          : await db.execute<{ customer_id: string }>(sql`
        delete from customer_group_member
         where customer_group_id = ${group.id} and customer_id = any(${uuids(ids)})
        returning customer_id`);
      const changes: MembershipChanges = new Map();
      for (const row of removed.rows) recordChange(changes, row.customer_id, group.id, 'removed');
      await recount([group.id]);
      await emitMembershipChanges(context, changes, 'manual');
      await audit(context, 'customer_group.remove_members', 'execute', group, undefined, {
        removed: removed.rows.length,
        customer_ids: removed.rows.map((row) => row.customer_id),
      });
      return { removed: removed.rows.length };
    }) satisfies OperationHandler<typeof customerGroupRemoveMembers>,

    members: (async (input, context) => {
      environmentOf(context);
      const group = await findGroup(input.id);
      const list = resolveList(input, {
        sortable: ['added_at'],
        defaultSort: [{ field: 'added_at', direction: 'desc' }],
      });
      const cursorQuery = { op: 'customer_group.members', filter: group.id, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<{
        id: string;
        added_at: Date;
        source: string;
        valid_until: Date | null;
      }>(sql`
        select m.customer_id as id, m.added_at, m.source, m.valid_until
          from customer_group_member m
         where m.customer_group_id = ${group.id}
           and ${after ? keysetWhere(list.sort, after, MEMBER_SORT) : sql`true`}
         order by ${orderBy(list.sort, MEMBER_SORT)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows = ids.length
        ? await db
            .select()
            .from(schema.customer)
            .where(sql`${schema.customer.id} = any(${uuids(ids)})`)
        : [];
      const presented = new Map(
        (await presentCustomers(rows)).map((customer, index) => [rows[index]?.id, customer]),
      );
      return {
        items: page.items.flatMap((member) => {
          const customer = presented.get(member.id);
          if (!customer) return [];
          return [
            {
              ...customer,
              membership: {
                source: member.source,
                added_at: new Date(member.added_at).toISOString(),
                valid_until: member.valid_until ? new Date(member.valid_until).toISOString() : null,
              },
            },
          ];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof customerGroupMembers>,

    previewRules: (async (input, context) => {
      environmentOf(context);
      const { predicate } = await compileRules(input.rules, deps.now());
      // §9.3: a dry run is bounded (≤ 30 s); the statement timeout ends the transaction.
      await db.execute(sql`set local statement_timeout = '30s'`);
      let counted;
      let sample;
      try {
        counted = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from customer c where ${CANDIDATES} and ${predicate}`,
        );
        sample = await db.execute<{ id: string }>(sql`
          select c.id from customer c where ${CANDIDATES} and ${predicate}
           order by c.created_at desc, c.id limit 10`);
      } catch (error) {
        if (JSON.stringify(error, Object.getOwnPropertyNames(error)).includes('57014')) {
          throw new ApiError({ code: 'TIMEOUT' });
        }
        throw error;
      }
      const ids = sample.rows.map((row) => row.id);
      const rows = ids.length
        ? await db
            .select()
            .from(schema.customer)
            .where(sql`${schema.customer.id} = any(${uuids(ids)})`)
        : [];
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
      return {
        matching_count: counted.rows[0]?.n ?? 0,
        sample: await presentCustomers(ordered),
      };
    }) satisfies OperationHandler<typeof customerGroupPreviewRules>,

    recompute: (async (input, context) => {
      environmentOf(context);
      const before = await findGroup(input.id, { lock: true });
      if (before.kind !== 'rule_based') throw customerError('NOT_RULE_BASED', 'id');
      if (before.recompute_status === 'queued' || before.recompute_status === 'running') {
        return presentGroup(before);
      }
      const [row] = await db
        .update(schema.customerGroup)
        .set({ recompute_status: 'queued', recompute_attempts: 0, recompute_due_at: null })
        .where(sql`${schema.customerGroup.id} = ${before.id}`)
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'customer_group.recompute', 'execute', row);
      return presentGroup(row);
    }) satisfies OperationHandler<typeof customerGroupRecompute>,
  };
}
