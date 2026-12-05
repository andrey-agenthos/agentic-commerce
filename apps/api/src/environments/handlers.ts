import {
  ApiError,
  checkSlug,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type environmentCreate,
  type environmentGet,
  type environmentList,
  type environmentOperationGet,
  type environmentOperationList,
  type storeCreate,
  type storeGet,
  type storeList,
  type storeUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, narrowToOrganization, ne, schema, sql } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { AccessResolver } from '../access/resolver.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { NO_ORGANIZATION_ID } from '../gateway/ports.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { callingUserId } from '../organizations/organizations.handlers.js';
import {
  createEnvironment,
  createStore,
  eventActorOf,
  assertOrganizationActive,
  assertRegionUsable,
  type ServiceDeps,
} from './service.js';
import type { RequestMeta } from './ports.js';
import {
  presentEnvironment,
  presentOperation,
  presentStore,
  storeAuditSnapshot,
  storeEventSnapshot,
  type EnvironmentRow,
  type StoreRow,
} from './present.js';

export type EnvironmentHandlerDeps = ServiceDeps & {
  access: AccessResolver;
  platformDomain: string;
};

const NAME_LIST: ListSpec = { sortable: ['name'], defaultSort: [{ field: 'name' }] };
const NEWEST_FIRST: ListSpec = { sortable: [], defaultSort: [{ field: 'id', direction: 'desc' }] };
const STORE_COLUMNS: SortColumns = { id: sql`s.id`, name: sql`s.name` };
const ENVIRONMENT_COLUMNS: SortColumns = { id: sql`e.id`, name: sql`e.name` };
const OPERATION_COLUMNS: SortColumns = { id: sql`p.id` };

function metaOf(context: OperationContext): RequestMeta {
  return {
    actor: { type: context.principal.actor.type, id: context.principal.actor.id },
    requestId: context.requestId,
    ip: context.request.ip,
    userAgent: context.request.userAgent,
    via: context.via,
  };
}

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

/**
 * The organization of an `authenticated` operation: they run in the platform scope, so the
 * organization named by `X-Organization` (already checked as a membership) is narrowed to here.
 */
async function enterOrganization(context: OperationContext): Promise<string> {
  const organizationId = context.principal.organizationId;
  if (organizationId === NO_ORGANIZATION_ID) {
    throw new ApiError({
      code: 'INVALID',
      field: 'X-Organization',
      details: { reason: 'organization_required' },
    });
  }
  if (context.scope.kind === 'platform') await narrowToOrganization(organizationId);
  return organizationId;
}

async function loadOrganization(organizationId: string) {
  const [row] = await db
    .select({
      id: schema.organization.id,
      status: schema.organization.status,
      default_region_code: schema.organization.default_region_code,
    })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  if (!row || row.status === 'deleted') throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

async function loadStore(reference: string): Promise<StoreRow | undefined> {
  const id = decodePublicId('str', reference);
  const [row] = await db
    .select()
    .from(schema.store)
    .where(
      id === undefined
        ? and(eq(schema.store.slug, reference), ne(schema.store.status, 'deleted'))
        : eq(schema.store.id, id),
    )
    .limit(1);
  return row;
}

async function environmentsOf(storeIds: readonly string[]): Promise<Map<string, EnvironmentRow[]>> {
  const byStore = new Map<string, EnvironmentRow[]>();
  if (storeIds.length === 0) return byStore;
  const rows = await db
    .select()
    .from(schema.environment)
    .where(
      and(
        inArray(schema.environment.store_id, [...storeIds]),
        ne(schema.environment.status, 'deleted'),
      ),
    )
    .orderBy(schema.environment.created_at);
  for (const row of rows) byStore.set(row.store_id, [...(byStore.get(row.store_id) ?? []), row]);
  return byStore;
}

export function environmentHandlers(deps: EnvironmentHandlerDeps): {
  storeList: OperationHandler<typeof storeList>;
  storeGet: OperationHandler<typeof storeGet>;
  storeCreate: OperationHandler<typeof storeCreate>;
  storeUpdate: OperationHandler<typeof storeUpdate>;
  environmentList: OperationHandler<typeof environmentList>;
  environmentGet: OperationHandler<typeof environmentGet>;
  environmentCreate: OperationHandler<typeof environmentCreate>;
  operationList: OperationHandler<typeof environmentOperationList>;
  operationGet: OperationHandler<typeof environmentOperationGet>;
} {
  const { access, platformDomain } = deps;
  const brandNames = deps.brandNames ?? [];

  /** §8.1 visibility: the member holds something on the store. Hidden stores look like missing ones. */
  async function canSeeStore(
    userId: string,
    organizationId: string,
    storeId: string,
  ): Promise<boolean> {
    const grant = await access.effectivePermissions(userId, organizationId, { storeId });
    return grant.size > 0;
  }

  async function visibleStoreIds(userId: string, organizationId: string): Promise<string[]> {
    const stores = await db.select({ id: schema.store.id }).from(schema.store);
    const visible: string[] = [];
    for (const { id } of stores) {
      if (await canSeeStore(userId, organizationId, id)) visible.push(id);
    }
    return visible;
  }

  async function currentOperation(environmentId: string) {
    const [row] = await db
      .select()
      .from(schema.environmentOperation)
      .where(
        and(
          eq(schema.environmentOperation.environment_id, environmentId),
          inArray(schema.environmentOperation.status, [
            'pending',
            'scheduled',
            'running',
            'awaiting_input',
          ]),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async function storeWithEnvironments(row: StoreRow) {
    const environments = (await environmentsOf([row.id])).get(row.id) ?? [];
    return presentStore(row, environments);
  }

  return {
    async storeList(input, context) {
      const organizationId = await enterOrganization(context);
      const userId = callingUserId(context);
      const list = resolveList(input, NAME_LIST);
      const visible = await visibleStoreIds(userId, organizationId);
      const statuses = input.status ?? ['active', 'pending_deletion'];
      const query = { op: 'store.list', filter: undefined, search: input.search, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, query) : undefined;
      if (visible.length === 0)
        return { items: [], page_info: buildPage([], list, query, context.cursors).page_info };
      const found = await db.execute<{ id: string; name: string }>(sql`
        select s.id, s.name from store s
         where s.id in (${sql.join(
           visible.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
           and s.status in (${sql.join(
             statuses.map((status) => sql`${status}`),
             sql`, `,
           )})
           ${input.search ? sql`and s.name ilike ${`%${input.search}%`}` : sql``}
           and ${after ? keysetWhere(list.sort, after, STORE_COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, STORE_COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, query, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.store).where(inArray(schema.store.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const environments = await environmentsOf(ids);
      const items = ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [presentStore(row, environments.get(id) ?? [])] : [];
      });
      return { items, page_info: page.page_info };
    },

    async storeGet(input, context) {
      const organizationId = await enterOrganization(context);
      const userId = callingUserId(context);
      const row = await loadStore(input.id);
      if (!row || !(await canSeeStore(userId, organizationId, row.id))) {
        throw new ApiError({ code: 'NOT_FOUND' });
      }
      return storeWithEnvironments(row);
    },

    async storeCreate(input, context) {
      const organizationId = context.principal.organizationId;
      const organization = await loadOrganization(organizationId);
      const { store, environments, operationIds } = await createStore(
        deps,
        {
          organizationId,
          organizationStatus: organization.status,
          defaultRegionCode: organization.default_region_code,
          name: input.name,
          slug: input.slug,
          regionCode: input.default_region_code,
          description: input.description,
          color: input.color,
          withSandbox: input.with_sandbox,
        },
        metaOf(context),
      );
      return {
        store: presentStore(store, environments),
        operation_ids: operationIds.map((id) => encodePublicId('eop', id)),
      };
    },

    async storeUpdate(input, context) {
      const organizationId = context.principal.organizationId;
      const organization = await loadOrganization(organizationId);
      assertOrganizationActive(organization.status);
      const before = await loadStore(input.id);
      if (!before) throw new ApiError({ code: 'NOT_FOUND' });
      const changes: Partial<typeof schema.store.$inferInsert> = {};
      if (input.name !== undefined) changes.name = input.name;
      if (input.description !== undefined) changes.description = input.description;
      if (input.color !== undefined) changes.color = input.color;
      if (input.sort !== undefined) changes.sort = input.sort;
      if (
        input.default_region_code !== undefined &&
        input.default_region_code !== before.default_region_code
      ) {
        await assertRegionUsable(input.default_region_code, 'default_region_code');
        changes.default_region_code = input.default_region_code;
      }
      if (input.slug !== undefined && input.slug !== before.slug) {
        // BR-F02-41: the slug is frozen once any environment is active.
        const [active] = await db
          .select({ id: schema.environment.id })
          .from(schema.environment)
          .where(
            and(
              eq(schema.environment.store_id, before.id),
              eq(schema.environment.status, 'active'),
            ),
          )
          .limit(1);
        if (active) throw invalid('slug', 'frozen_after_activation');
        const problem = checkSlug(input.slug, 'store', { brandNames });
        if (problem) throw invalid('slug', problem);
        const [clash] = await db
          .select({ id: schema.store.id })
          .from(schema.store)
          .where(
            and(
              eq(schema.store.slug, input.slug),
              ne(schema.store.status, 'deleted'),
              ne(schema.store.id, before.id),
            ),
          )
          .limit(1);
        if (clash) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        changes.slug = input.slug;
      }
      if (Object.keys(changes).length === 0) return storeWithEnvironments(before);
      const [after] = await db
        .update(schema.store)
        .set({
          ...changes,
          version: sql`${schema.store.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.store.id, before.id))
        .returning();
      if (!after) throw new ApiError({ code: 'NOT_FOUND' });
      const meta = metaOf(context);
      await emitOrganizationEvent({
        type: 'store.updated',
        subject: { id: after.id },
        data: storeEventSnapshot(after),
        actor: { type: eventActorOf(meta.actor.type), id: meta.actor.id },
        actorVia: meta.via,
        correlationId: meta.requestId,
      });
      await deps.audit.write({
        operation: 'store.update',
        action: 'update',
        organizationId,
        storeId: after.id,
        resource: { type: 'store', id: after.id, display: after.name },
        actor: meta.actor,
        before: storeAuditSnapshot(before),
        after: storeAuditSnapshot(after),
        requestId: meta.requestId,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        via: meta.via,
      });
      return storeWithEnvironments(after);
    },

    async environmentList(input, context) {
      const organizationId = await enterOrganization(context);
      const userId = callingUserId(context);
      const list = resolveList(input, NAME_LIST);
      const visible = await visibleStoreIds(userId, organizationId);
      let storeIds = visible;
      if (input.store_id !== undefined) {
        const decoded = decodePublicId('str', input.store_id);
        storeIds = decoded !== undefined && visible.includes(decoded) ? [decoded] : [];
      }
      const query = {
        op: 'environment.list',
        filter: undefined,
        search: input.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, query) : undefined;
      if (storeIds.length === 0)
        return { items: [], page_info: buildPage([], list, query, context.cursors).page_info };
      const statuses = input.status ?? [
        'provisioning',
        'active',
        'maintenance',
        'suspended',
        'pending_deletion',
        'deleting',
        'failed',
      ];
      const found = await db.execute<{ id: string; name: string }>(sql`
        select e.id, e.name from environment e
         where e.store_id in (${sql.join(
           storeIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
           and e.status in (${sql.join(
             statuses.map((status) => sql`${status}`),
             sql`, `,
           )})
           ${
             input.type
               ? sql`and e.type in (${sql.join(
                   input.type.map((type) => sql`${type}`),
                   sql`, `,
                 )})`
               : sql``
           }
           ${input.search ? sql`and e.name ilike ${`%${input.search}%`}` : sql``}
           and ${after ? keysetWhere(list.sort, after, ENVIRONMENT_COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, ENVIRONMENT_COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, query, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.environment).where(inArray(schema.environment.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentEnvironment(row, platformDomain)] : [];
        }),
        page_info: page.page_info,
      };
    },

    async environmentGet(input, context) {
      const organizationId = await enterOrganization(context);
      const userId = callingUserId(context);
      const id = decodePublicId('env', input.id);
      const [row] =
        id === undefined
          ? []
          : await db
              .select()
              .from(schema.environment)
              .where(eq(schema.environment.id, id))
              .limit(1);
      if (
        !row ||
        row.status === 'deleted' ||
        !(await canSeeStore(userId, organizationId, row.store_id))
      ) {
        throw new ApiError({ code: 'NOT_FOUND' });
      }
      return presentEnvironment(row, platformDomain, await currentOperation(row.id));
    },

    async environmentCreate(input, context) {
      const organizationId = context.principal.organizationId;
      const organization = await loadOrganization(organizationId);
      const store = await loadStore(input.store_id);
      if (store?.status !== 'active') throw new ApiError({ code: 'NOT_FOUND', field: 'store_id' });
      const created = await createEnvironment(
        deps,
        {
          organizationId,
          organizationStatus: organization.status,
          store,
          name: input.name,
          slug: input.slug,
          type: input.type,
          regionCode: input.region_code,
          releaseChannel: input.release_channel,
          source: input.source,
          color: input.color,
          description: input.description,
        },
        metaOf(context),
      );
      return {
        environment: presentEnvironment(
          created.environment,
          platformDomain,
          await currentOperation(created.environment.id),
        ),
        operation_id: encodePublicId('eop', created.operationId),
      };
    },

    async operationList(input, context) {
      const organizationId = context.principal.organizationId;
      const list = resolveList(input, NEWEST_FIRST);
      const query = {
        op: 'environment_operation.list',
        filter: undefined,
        search: undefined,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, query) : undefined;
      const environmentId =
        input.environment_id === undefined
          ? undefined
          : decodePublicId('env', input.environment_id);
      if (input.environment_id !== undefined && environmentId === undefined) {
        throw invalid('environment_id', 'format');
      }
      const found = await db.execute<{ id: string }>(sql`
        select p.id from environment_operation p
         where p.organization_id = ${organizationId}::uuid
           ${environmentId ? sql`and p.environment_id = ${environmentId}::uuid` : sql``}
           ${
             input.type
               ? sql`and p.type in (${sql.join(
                   input.type.map((type) => sql`${type}`),
                   sql`, `,
                 )})`
               : sql``
           }
           ${
             input.status
               ? sql`and p.status in (${sql.join(
                   input.status.map((status) => sql`${status}`),
                   sql`, `,
                 )})`
               : sql``
           }
           and ${after ? keysetWhere(list.sort, after, OPERATION_COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, OPERATION_COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, query, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.environmentOperation)
              .where(inArray(schema.environmentOperation.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentOperation(row)] : [];
        }),
        page_info: page.page_info,
      };
    },

    async operationGet(input) {
      const id = decodePublicId('eop', input.id);
      const [row] =
        id === undefined
          ? []
          : await db
              .select()
              .from(schema.environmentOperation)
              .where(eq(schema.environmentOperation.id, id))
              .limit(1);
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      return presentOperation(row);
    },
  };
}
