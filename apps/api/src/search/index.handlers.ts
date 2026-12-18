import {
  ApiError,
  decodePublicId,
  resolveList,
  searchError,
  type ListSpec,
  type searchIndexCancelBuild,
  type searchIndexDocument,
  type searchIndexGet,
  type searchIndexList,
  type searchIndexReindex,
  type searchIndexReindexEntities,
  type searchIndexRollback,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { SearchDependencies } from './ports.js';
import { searchIndexPorts, type SearchIndexOptions } from './index-builder.js';
import { ROLLBACK_HOURS, presentIndex, searchIndexService } from './indexes.js';
import { enqueueSearchTasks } from './tasks.js';

// F22 §9.2.3 index management (slice F22.3).

const LIST_SPEC: ListSpec = {
  filters: {
    kind: ['eq'],
    channel_id: ['eq', 'in'],
    locale: ['eq', 'in'],
    status: ['eq', 'in'],
  },
  sortable: ['alias'],
  defaultSort: [{ field: 'alias', direction: 'asc' }],
};
const SORT_COLUMNS: SortColumns = { id: sql`alias`, alias: sql`alias` };
const FILTER_COLUMNS: FilterColumns = {
  kind: { expr: sql`kind`, type: 'text' },
  channel_id: { expr: sql`channel_id`, type: 'uuid', prefix: 'chn' },
  locale: { expr: sql`locale`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
};

const actorOf = (context: OperationContext) => {
  const actor = (context as { principal?: { actor?: { type: string; id: string | null } } })
    .principal?.actor;
  return actor ? { type: actor.type, id: actor.id } : null;
};

export function searchIndexHandlers(deps: SearchDependencies, options: SearchIndexOptions = {}) {
  /** The ports and service of the caller's environment. */
  function scoped(context: OperationContext) {
    const ports = searchIndexPorts(environmentOf(context).id, options);
    return { ports, service: searchIndexService(ports) };
  }

  async function byId(service: ReturnType<typeof searchIndexService>, ref: string) {
    const id = ref.startsWith('sxi_') ? decodePublicId('sxi', ref) : undefined;
    if (!id) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const [row] = await service.rows(sql`id = ${id}`);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    return row;
  }

  function audit(
    context: OperationContext,
    operation: string,
    row: Parameters<typeof presentIndex>[0],
    before: ReturnType<typeof presentIndex> | null,
  ) {
    const after = presentIndex(row);
    return writeAudit(deps.audit, context, {
      operation,
      action: 'execute',
      resource: { type: 'search_index', id: after.id, display: after.alias },
      before,
      after,
    });
  }

  return {
    list: (async (input, context) => {
      const { ports, service } = scoped(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'search_index.list',
        filter: input.filter ?? null,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<{ id: string; alias: string }>(sql`
        select alias as id, alias from (
          select distinct alias from search_index
          where status <> 'deleted' and ${predicateToSql(list.filter, FILTER_COLUMNS)}) a
        where ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const aliases = page.items.map((item) => item.alias);
      const versions =
        aliases.length === 0
          ? []
          : await service.rows(
              sql`alias = any(${sql.param(aliases)}::text[]) and status <> 'deleted'`,
            );
      const health = await ports.engine().health();
      const now = ports.now().getTime();
      // §11 lag: due tasks for the alias's channel (or every channel) and the oldest of them.
      const queue = await db.execute<{
        channel_id: string | null;
        pending: number;
        oldest: Date | string | null;
      }>(sql`
        select channel_id, count(*)::int as pending, min(enqueued_at) as oldest
        from search_index_task
        where index_kind = 'storefront_products' and not_before <= ${new Date(now)}
        group by channel_id`);
      const lagOf = (channelId: string | null) => {
        const mine = queue.rows.filter(
          (row) => row.channel_id === null || row.channel_id === channelId,
        );
        const oldest = Math.min(
          ...mine.map((row) => (row.oldest ? new Date(row.oldest).getTime() : now)),
          now,
        );
        return {
          pending_tasks: mine.reduce((sum, row) => sum + row.pending, 0),
          lag_seconds: Math.max(0, Math.round((now - oldest) / 1000)),
        };
      };
      const items = aliases.map((alias) => {
        const mine = versions.filter((row) => row.alias === alias);
        const live = mine.find((row) => row.status === 'live') ?? null;
        const building =
          mine.find((row) => (service.inProgress as readonly string[]).includes(row.status)) ??
          null;
        const rollback =
          mine
            .filter(
              (row) =>
                row.status === 'retired' &&
                row.retired_at !== null &&
                new Date(row.retired_at).getTime() > now - ROLLBACK_HOURS * 3_600_000,
            )
            .sort((a, b) => b.index_version - a.index_version)[0] ?? null;
        const sample = live ?? building ?? mine[0];
        return {
          alias,
          kind: sample?.kind ?? 'storefront_products',
          channel_id: sample ? presentIndex(sample).channel_id : null,
          locale: sample?.locale ?? '',
          live: live ? presentIndex(live) : null,
          building: building ? presentIndex(building) : null,
          rollback: rollback ? presentIndex(rollback) : null,
          ...lagOf(sample?.channel_id ?? null),
          health: live === null ? ('building' as const) : health.status,
        };
      });
      return { items, page_info: page.page_info };
    }) satisfies OperationHandler<typeof searchIndexList>,

    get: (async (input, context) => {
      const { service } = scoped(context);
      return presentIndex(await byId(service, input.id));
    }) satisfies OperationHandler<typeof searchIndexGet>,

    reindex: (async (input, context) => {
      const environment = environmentOf(context);
      const { ports, service } = scoped(context);
      const channels = await ports.channelLocales();
      let targets = channels.flatMap((channel) =>
        channel.locales.map((locale) => ({ channelId: channel.id, locale })),
      );
      if (input.kind === 'admin') {
        // The admin index arrives with F22.11.
        throw new ApiError({ code: 'INVALID', field: 'kind' });
      }
      if (input.scope === 'channel') {
        if (!input.channel) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
        const resolved = await deps.channels.resolve(environment.id, [input.channel]);
        const channelId = resolved.get(input.channel);
        if (!channelId) throw new ApiError({ code: 'NOT_FOUND', field: 'channel' });
        targets = targets.filter((target) => target.channelId === channelId);
      }
      if (input.scope === 'alias') {
        if (!input.alias) throw new ApiError({ code: 'REQUIRED', field: 'alias' });
        const [row] = await service.rows(sql`alias = ${input.alias}`);
        if (!row?.channel_id) throw new ApiError({ code: 'NOT_FOUND', field: 'alias' });
        targets = [{ channelId: row.channel_id, locale: row.locale }];
      }
      if (input.locale) targets = targets.filter((target) => target.locale === input.locale);
      if (targets.length === 0) throw new ApiError({ code: 'NOT_FOUND', field: 'scope' });
      const started = [];
      for (const target of targets) {
        const row = await service.start(
          environment.id,
          target.channelId,
          target.locale,
          'manual',
          actorOf(context),
          context,
        );
        await audit(context, 'search_index.reindex', row, null);
        started.push(presentIndex(row));
      }
      return { data: started };
    }) satisfies OperationHandler<typeof searchIndexReindex>,

    cancelBuild: (async (input, context) => {
      const { service } = scoped(context);
      const row = await byId(service, input.id);
      if (!(service.inProgress as readonly string[]).includes(row.status)) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { status: row.status },
        });
      }
      const failed = await service.fail(row, 'SUPERSEDED', 'The build was cancelled.', context);
      await audit(context, 'search_index.cancel_build', failed, presentIndex(row));
      return presentIndex(failed);
    }) satisfies OperationHandler<typeof searchIndexCancelBuild>,

    rollback: (async (input, context) => {
      const { ports, service } = scoped(context);
      const since = new Date(ports.now().getTime() - ROLLBACK_HOURS * 3_600_000);
      const retired = await service.rows(
        sql`alias = ${input.alias} and status = 'retired' and retired_at > ${since}`,
      );
      const target = retired.sort((a, b) => b.index_version - a.index_version)[0];
      if (!target) throw searchError('SEARCH_ROLLBACK_UNAVAILABLE', 'alias');
      const live = await service.promote(target, true, context);
      await audit(context, 'search_index.rollback', live, presentIndex(target));
      return presentIndex(live);
    }) satisfies OperationHandler<typeof searchIndexRollback>,

    document: (async (input, context) => {
      const { ports, service } = scoped(context);
      const [live] = await service.rows(sql`alias = ${input.alias} and status = 'live'`);
      if (!live) throw new ApiError({ code: 'NOT_FOUND', field: 'alias' });
      const id = input.product.startsWith('prd_') ? input.product : null;
      const document = id ? await ports.engine().getDocument(live.physical_name, id) : null;
      if (!document) throw new ApiError({ code: 'NOT_FOUND', field: 'product' });
      return {
        alias: live.alias,
        index_id: presentIndex(live).id,
        index_version: live.index_version,
        document,
      };
    }) satisfies OperationHandler<typeof searchIndexDocument>,

    /** F22.4: queues products for the incremental indexer (§8.11). */
    reindexEntities: (async (input, context) => {
      const environment = environmentOf(context);
      const ids = input.ids.map((ref, index) => {
        const id = decodePublicId('prd', ref);
        if (!id) throw new ApiError({ code: 'NOT_FOUND', field: `ids[${String(index)}]` });
        return id;
      });
      const enqueued = await enqueueSearchTasks(
        environment.id,
        ids.map((id) => ({
          entity_type: 'product' as const,
          entity_id: id,
          operation: 'upsert' as const,
        })),
      );
      return { enqueued };
    }) satisfies OperationHandler<typeof searchIndexReindexEntities>,
  };
}
