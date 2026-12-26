import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type CompatibilityReportOutput,
  type LayoutDefinitionVersionSummary,
  type ListSpec,
  type StorefrontClient,
  type layoutDefinitionGet,
  type layoutDefinitionList,
  type layoutDefinitionPush,
  type storefrontClientCreate,
  type storefrontClientDelete,
  type storefrontClientGet,
  type storefrontClientList,
  type storefrontClientUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  checkCompatibility,
  definitionsHash,
  validateDefinitions,
  type Definitions,
} from '@commerce/layouts';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { invalid, invalidDefinitions, isUniqueViolation, layoutError } from './errors.js';
import { MAX_STOREFRONT_CLIENTS, type LayoutsDependencies } from './ports.js';

type ClientRow = typeof schema.storefrontClient.$inferSelect;
type VersionRow = typeof schema.layoutDefinitionVersion.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();

const CLIENT_LIST: ListSpec = {
  sortable: ['key', 'name', 'created_at'],
  defaultSort: [{ field: 'key' }],
};
const CLIENT_COLUMNS: SortColumns = {
  id: sql`c.id`,
  key: sql`c.key`,
  name: sql`lower(c.name)`,
  created_at: sql`c.created_at`,
};
const VERSION_LIST: ListSpec = {
  sortable: ['number', 'created_at'],
  defaultSort: [{ field: 'number', direction: 'desc' }],
};
const VERSION_COLUMNS: SortColumns = {
  id: sql`v.id`,
  number: sql`v.number`,
  created_at: sql`v.created_at`,
};

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function actorOf(context: OperationContext) {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
}

/** A user session in production; API keys (CI) are exempt from step-up (BR-F27-07). */
function needsStepUp(context: OperationContext): boolean {
  return environmentOf(context).kind === 'production' && context.principal.actor.type === 'user';
}

const PREVIEW_ORIGIN = /^(https:\/\/|http:\/\/([a-z0-9-]+\.)*localhost(:\d+)?\/)/;

/** §5.1: a preview URL is https (http on localhost) and carries both placeholders. */
export function previewTemplateProblem(template: string): boolean {
  return (
    template.length > 2048 ||
    !PREVIEW_ORIGIN.test(template) ||
    !template.includes('{path}') ||
    !template.includes('{token}')
  );
}

function emptyReport(number: number | null): CompatibilityReportOutput {
  return {
    from_version: number,
    to_version: number,
    changes: [],
    affected: [],
    counts: { changes: 0, non_breaking: 0, warnings: 0, breaking: 0, affected_layouts: 0 },
  };
}

function presentVersion(
  row: VersionRow,
  clientKey: string,
  activeId: string | null,
): LayoutDefinitionVersionSummary {
  return {
    id: encodePublicId('ldv', row.id),
    client_key: clientKey,
    number: row.number,
    definitions_hash: row.definitions_hash,
    sdk_name: row.sdk_name,
    sdk_version: row.sdk_version,
    source: row.source,
    applied_with_breaking: row.applied_with_breaking,
    is_active: row.id === activeId,
    report: row.compatibility_report as CompatibilityReportOutput,
    created_at: iso(row.created_at),
    created_by: { type: row.created_by_type, id: row.created_by_id },
  };
}

function presentClient(row: ClientRow, active: VersionRow | null): StorefrontClient {
  return {
    id: encodePublicId('sfc', row.id),
    key: row.key,
    name: row.name,
    channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
    preview_url_template: row.preview_url_template,
    active_definition_version: active
      ? {
          id: encodePublicId('ldv', active.id),
          number: active.number,
          definitions_hash: active.definitions_hash,
          sdk_name: active.sdk_name,
          sdk_version: active.sdk_version,
          pushed_at: iso(active.created_at),
        }
      : null,
    last_pushed_at: row.last_pushed_at === null ? null : iso(row.last_pushed_at),
    version: row.version,
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function auditSnapshot(row: ClientRow): Record<string, unknown> {
  const columns: Record<string, unknown> = { ...row };
  delete columns['private_metadata'];
  return columns;
}

/** The handlers of the `storefront_client.*` and `layout_definition.*` operations (F27 §9.1). */
export function layoutsHandlers(deps: LayoutsDependencies) {
  async function loadClient(
    value: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<ClientRow> {
    const id = decodePublicId('sfc', value);
    const where =
      id === undefined
        ? sql`${schema.storefrontClient.key} = ${value}`
        : sql`${schema.storefrontClient.id} = ${id}`;
    const query = db.select().from(schema.storefrontClient).where(where).limit(1);
    const rows = await (options.lock ? query.for('update') : query);
    const row = rows[0];
    if (!row) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', options.field ?? 'id');
    return row;
  }

  async function loadVersion(id: string | null): Promise<VersionRow | null> {
    if (id === null) return null;
    const rows = await db
      .select()
      .from(schema.layoutDefinitionVersion)
      .where(sql`${schema.layoutDefinitionVersion.id} = ${id}`)
      .limit(1);
    return rows[0] ?? null;
  }

  async function view(row: ClientRow): Promise<StorefrontClient> {
    return presentClient(row, await loadVersion(row.active_definition_version_id));
  }

  async function resolveChannels(references: readonly string[]): Promise<string[]> {
    const unique = [...new Set(references)];
    const found = await deps.channels.resolve(unique);
    const ids: string[] = [];
    for (const [index, reference] of references.entries()) {
      const id = found.get(reference);
      if (id === undefined) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: `channel_ids[${String(index)}]`,
          details: { reference, resource: 'channel' },
        });
      }
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  async function announce(
    context: OperationContext,
    type: 'storefront_client.created' | 'storefront_client.updated' | 'storefront_client.deleted',
    row: ClientRow,
    data: StorefrontClient,
    changes?: Record<string, [unknown, unknown]>,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: row.id },
      data,
      ...(changes === undefined ? {} : { changes }),
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: ClientRow | null,
    after: ClientRow | null,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const environment = environmentOf(context);
    const row = after ?? before;
    if (!row) return;
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'storefront_client', id: row.id, display: row.name },
      actor: context.principal.actor,
      before: before ? auditSnapshot(before) : null,
      after: after ? auditSnapshot(after) : null,
      context: extra,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      via: context.via,
    });
  }

  const get: OperationHandler<typeof storefrontClientGet> = async (input) =>
    view(await loadClient(input.id));

  const list: OperationHandler<typeof storefrontClientList> = async (input, context) => {
    const resolved = resolveList(input, CLIENT_LIST);
    const cursorQuery = {
      op: 'storefront_client.list',
      filter: undefined,
      search: resolved.search,
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const conditions = [sql`true`];
    if (resolved.search) {
      const pattern = `%${resolved.search.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(sql`(c.name ilike ${pattern} or c.key ilike ${pattern})`);
    }
    if (after) conditions.push(keysetWhere(resolved.sort, after, CLIENT_COLUMNS));
    const found = await db.execute<{ id: string; key: string; name: string; created_at: Date }>(sql`
      select c.id, c.key, lower(c.name) as name, c.created_at
        from storefront_client c
       where ${sql.join(conditions, sql` and `)}
       order by ${orderBy(resolved.sort, CLIENT_COLUMNS)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: StorefrontClient[] = [];
    for (const { id } of page.items) {
      const rows = await db
        .select()
        .from(schema.storefrontClient)
        .where(sql`${schema.storefrontClient.id} = ${id}`)
        .limit(1);
      const row = rows[0];
      if (row) items.push(await view(row));
    }
    return { items, page_info: page.page_info };
  };

  const create: OperationHandler<typeof storefrontClientCreate> = async (input, context) => {
    environmentOf(context);
    if (
      input.preview_url_template !== undefined &&
      input.preview_url_template !== null &&
      previewTemplateProblem(input.preview_url_template)
    ) {
      throw invalid('preview_url_template', 'preview_template');
    }
    const channelIds = await resolveChannels(input.channel_ids ?? []);
    const counted = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from storefront_client`,
    );
    if ((counted.rows[0]?.n ?? 0) >= MAX_STOREFRONT_CLIENTS) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: 'storefront_clients.max', max: MAX_STOREFRONT_CLIENTS },
      });
    }
    const actor = context.principal.actor;
    let row: ClientRow | undefined;
    try {
      [row] = await db
        .insert(schema.storefrontClient)
        .values({
          key: input.key,
          name: input.name,
          channel_ids: channelIds,
          preview_url_template: input.preview_url_template ?? null,
          metadata: input.metadata ?? {},
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiError({ code: 'UNIQUE', field: 'key' });
      throw error;
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const result = presentClient(row, null);
    await announce(context, 'storefront_client.created', row, result);
    await audit(context, 'storefront_client.create', 'create', null, row);
    return result;
  };

  const update: OperationHandler<typeof storefrontClientUpdate> = async (input, context) => {
    environmentOf(context);
    const current = await loadClient(input.id, { lock: true });
    assertExpectedVersion(current.version, input.expected_version);
    const next: Partial<ClientRow> = {};
    if (input.name !== undefined) next.name = input.name;
    if (input.metadata !== undefined) next.metadata = input.metadata;
    if (input.preview_url_template !== undefined) {
      if (
        input.preview_url_template !== null &&
        previewTemplateProblem(input.preview_url_template)
      ) {
        throw invalid('preview_url_template', 'preview_template');
      }
      next.preview_url_template = input.preview_url_template;
    }
    if (input.channel_ids !== undefined) {
      const channelIds = await resolveChannels(input.channel_ids);
      // Narrowing the served channels strands the layouts of the dropped ones (F27 §9.1).
      const removed =
        channelIds.length === 0 ? [] : current.channel_ids.filter((id) => !channelIds.includes(id));
      if (removed.length > 0 && input.confirm !== true) {
        const layouts = await deps.layouts.channelLayoutCount(current.id, removed);
        if (layouts > 0) {
          throw new ApiError(
            { code: 'CONFIRMATION_REQUIRED', field: 'confirm', details: { layouts } },
            { status: 409 },
          );
        }
      }
      next.channel_ids = channelIds;
    }
    const changed: Partial<ClientRow> = {};
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(next) as (keyof ClientRow)[]) {
      if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
        Object.assign(changed, { [key]: next[key] });
        changes[key] = [current[key] ?? null, next[key] ?? null];
      }
    }
    if (Object.keys(changed).length === 0) return view(current);
    const actor = context.principal.actor;
    const [row] = await db
      .update(schema.storefrontClient)
      .set({
        ...changed,
        version: sql`${schema.storefrontClient.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.storefrontClient.id} = ${current.id}`)
      .returning();
    if (!row) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', 'id');
    const result = await view(row);
    await announce(context, 'storefront_client.updated', row, result, changes);
    await audit(context, 'storefront_client.update', 'update', current, row);
    return result;
  };

  const remove: OperationHandler<typeof storefrontClientDelete> = async (input, context) => {
    environmentOf(context);
    const current = await loadClient(input.id, { lock: true });
    const layouts = await deps.layouts.layoutCount(current.id);
    if (input.confirm !== true) {
      throw new ApiError(
        { code: 'CONFIRMATION_REQUIRED', field: 'confirm', details: { layouts } },
        { status: 409 },
      );
    }
    if (needsStepUp(context)) await deps.stepUp.require(context);
    const result = await view(current);
    await db
      .delete(schema.storefrontClient)
      .where(sql`${schema.storefrontClient.id} = ${current.id}`);
    await announce(context, 'storefront_client.deleted', current, result);
    await audit(context, 'storefront_client.delete', 'delete', current, null, {
      deleted_layouts: layouts,
    });
    return { id: result.id, deleted_layouts: layouts };
  };

  const push: OperationHandler<typeof layoutDefinitionPush> = async (input, context) => {
    const environment = environmentOf(context);
    const client = await loadClient(input.client_key, { lock: true, field: 'client_key' });
    const checked = validateDefinitions(input.definitions);
    if (!checked.valid) throw invalidDefinitions(checked.issues);
    const definitions = checked.definitions;
    const hash = definitionsHash(definitions);
    const dryRun = input.dry_run === true;

    const active = await loadVersion(client.active_definition_version_id);
    if (active && active.definitions_hash === hash) {
      return {
        version: { id: encodePublicId('ldv', active.id), number: active.number },
        unchanged: true,
        dry_run: dryRun,
        report: emptyReport(active.number),
      };
    }

    const usage = await deps.layouts.usage(client.id);
    const compared = checkCompatibility(
      active ? (active.definitions as unknown as Definitions) : null,
      definitions,
      usage,
    );
    const report: CompatibilityReportOutput = {
      from_version: active?.number ?? null,
      to_version: dryRun ? null : (active?.number ?? 0) + 1,
      changes: compared.changes,
      affected: compared.affected.map((layout) => ({
        layout_id: layout.layout_id,
        target: layout.target,
        channel_id: layout.channel_id,
        reasons: layout.reasons.map((reason) => ({ ...reason })),
      })),
      counts: compared.counts,
    };
    if (dryRun) return { version: null, unchanged: false, dry_run: true, report };

    const breaking = report.counts.breaking > 0 && report.affected.length > 0;
    if (breaking && input.allow_breaking !== true) {
      throw layoutError('LAYOUT_DEFINITIONS_BREAKING', 'definitions', { report });
    }
    if (breaking && needsStepUp(context)) await deps.stepUp.require(context);

    const actor = context.principal.actor;
    const [maxRow] = await db
      .select({ n: sql<number>`coalesce(max(${schema.layoutDefinitionVersion.number}), 0)::int` })
      .from(schema.layoutDefinitionVersion)
      .where(sql`${schema.layoutDefinitionVersion.storefront_client_id} = ${client.id}`);
    const number = (maxRow?.n ?? 0) + 1;
    report.to_version = number;
    const [version] = await db
      .insert(schema.layoutDefinitionVersion)
      .values({
        environment_id: environment.id,
        storefront_client_id: client.id,
        number,
        definitions: definitions,
        definitions_hash: hash,
        sdk_name: input.sdk_name,
        sdk_version: input.sdk_version,
        source: input.source ?? {},
        compatibility_report: report,
        applied_with_breaking: breaking,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })
      .returning();
    if (!version) throw new ApiError({ code: 'INTERNAL' });
    const [row] = await db
      .update(schema.storefrontClient)
      .set({
        active_definition_version_id: version.id,
        last_pushed_at: sql`now()`,
        version: sql`${schema.storefrontClient.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.storefrontClient.id} = ${client.id}`)
      .returning();
    if (!row) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', 'client_key');

    // BR-F27-05: affected layouts need attention; the others are revalidated lazily (§8.6).
    await deps.layouts.markAttention(client.id, compared.affected);

    const via = context.via ? { actorVia: context.via } : {};
    await emitEvent({
      type: 'layout_definition.pushed',
      subject: { id: client.id },
      data: {
        client_key: client.key,
        version_number: number,
        version_id: encodePublicId('ldv', version.id),
        applied_with_breaking: breaking,
        counts: report.counts,
      },
      actor: actorOf(context),
      ...via,
      correlationId: context.requestId,
    });
    for (const layout of report.affected) {
      await emitEvent({
        type: 'storefront_layout.attention_changed',
        subject: { id: decodePublicId('lay', layout.layout_id) ?? layout.layout_id },
        data: {
          layout_id: layout.layout_id,
          state: 'needs_attention' as const,
          reasons: layout.reasons,
        },
        actor: actorOf(context),
        ...via,
        correlationId: context.requestId,
      });
    }
    await audit(context, 'layout_definition.push', 'execute', client, row, {
      version_number: number,
      definitions_hash: hash,
      applied_with_breaking: breaking,
      affected_layouts: report.counts.affected_layouts,
      sdk_name: input.sdk_name,
      sdk_version: input.sdk_version,
    });
    return {
      version: { id: encodePublicId('ldv', version.id), number },
      unchanged: false,
      dry_run: false,
      report,
    };
  };

  const versionList: OperationHandler<typeof layoutDefinitionList> = async (input, context) => {
    const client = await loadClient(input.client_key, { field: 'client_key' });
    const resolved = resolveList(input, VERSION_LIST);
    const cursorQuery = {
      op: 'layout_definition.list',
      filter: undefined,
      search: client.id,
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const conditions = [sql`v.storefront_client_id = ${client.id}`];
    if (after) conditions.push(keysetWhere(resolved.sort, after, VERSION_COLUMNS));
    const found = await db.execute<{ id: string; number: number; created_at: Date }>(sql`
      select v.id, v.number, v.created_at
        from layout_definition_version v
       where ${sql.join(conditions, sql` and `)}
       order by ${orderBy(resolved.sort, VERSION_COLUMNS)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: LayoutDefinitionVersionSummary[] = [];
    for (const { id } of page.items) {
      const rows = await db
        .select()
        .from(schema.layoutDefinitionVersion)
        .where(sql`${schema.layoutDefinitionVersion.id} = ${id}`)
        .limit(1);
      const row = rows[0];
      if (row) items.push(presentVersion(row, client.key, client.active_definition_version_id));
    }
    return { items, page_info: page.page_info };
  };

  const versionGet: OperationHandler<typeof layoutDefinitionGet> = async (input) => {
    const id = decodePublicId('ldv', input.id);
    if (id === undefined) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', 'id');
    const row = await loadVersion(id);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const clients = await db
      .select()
      .from(schema.storefrontClient)
      .where(sql`${schema.storefrontClient.id} = ${row.storefront_client_id}`)
      .limit(1);
    const client = clients[0];
    if (!client) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', 'id');
    return {
      ...presentVersion(row, client.key, client.active_definition_version_id),
      definitions: row.definitions,
    };
  };

  return { get, list, create, update, remove, push, versionList, versionGet };
}
