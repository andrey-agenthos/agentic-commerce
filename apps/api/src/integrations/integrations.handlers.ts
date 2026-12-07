import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  ERP_ENTITLEMENT_CATEGORIES,
  integrationError,
  resolveList,
  type IntegrationCategory,
  type IntegrationTestResult,
  type ListSpec,
  type integrationConnectionConnectLink,
  type integrationConnectionCreate,
  type integrationConnectionDelete,
  type integrationConnectionDisable,
  type integrationConnectionEnable,
  type integrationConnectionGet,
  type integrationConnectionHealthCheck,
  type integrationConnectionList,
  type integrationConnectionRestore,
  type integrationConnectionRetry,
  type integrationConnectionSetCredentials,
  type integrationConnectionSetDebugLogging,
  type integrationConnectionTest,
  type integrationConnectionUpdate,
  type integrationDefinitionGet,
  type integrationDefinitionList,
  type integrationLogGet,
  type integrationLogList,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  credentialHints,
  openBlob,
  parseCertificate,
  sealBlob,
  validateAgainstSchema,
  type CredentialBlob,
} from './credentials.js';
import {
  channelId,
  connectionId,
  connectionSnapshot,
  logId,
  presentConnection,
  presentDefinition,
  presentDefinitionSummary,
} from './present.js';
import type { IntegrationsDependencies } from './ports.js';
import { enabledCapabilities, type IntegrationService } from './service.js';
import { maskPii } from './mask.js';

// F24 §6, §7.1, §8.2, §9.1 (slices F24.1, F24.2, F24.4): the catalog, connection lifecycle,
// credentials and logs. OAuth (`authorize_*`, refresh) is F24.3; streams F24.6; inbound F24.5.

type ConnectionRow = schema.IntegrationConnectionRow;
type DefinitionRow = schema.IntegrationDefinitionRow;
type Status = schema.ConnectionStatusValue;

const DELETE_RETENTION_MS = 30 * 24 * 3_600_000;
const MAX_DEBUG_MS = 24 * 3_600_000;

const DEFINITION_SPEC: ListSpec = {
  filters: {},
  sortable: ['sort', 'created_at'],
  defaultSort: [{ field: 'sort' }],
};
const DEFINITION_SORT: SortColumns = {
  id: sql`d.id`,
  sort: sql`d.sort`,
  created_at: sql`d.created_at`,
};
const DEFINITION_FILTERS: FilterColumns = {
  id: { expr: sql`d.id`, type: 'uuid', prefix: 'int' },
  created_at: { expr: sql`d.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`d.updated_at`, type: 'timestamp' },
};
const CONNECTION_SPEC: ListSpec = {
  filters: {},
  sortable: ['name', 'created_at', 'updated_at', 'last_success_at'],
  defaultSort: [{ field: 'name' }],
};
const CONNECTION_SORT: SortColumns = {
  id: sql`c.id`,
  name: sql`name_key`,
  created_at: sql`c.created_at`,
  updated_at: sql`c.updated_at`,
  last_success_at: sql`c.last_success_at`,
};
const CONNECTION_FILTERS: FilterColumns = {
  id: { expr: sql`c.id`, type: 'uuid', prefix: 'con' },
  created_at: { expr: sql`c.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`c.updated_at`, type: 'timestamp' },
};
const LOG_SPEC: ListSpec = {
  filters: {},
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const LOG_SORT: SortColumns = { id: sql`id`, created_at: sql`created_at` };
const LOG_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'ilg' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`created_at`, type: 'timestamp' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return new ApiError({ code: 'UNIQUE', field });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

function decodeConnection(ref: string, field = 'id'): string {
  const id = decodePublicId('con', ref);
  if (!id) throw notFound(field);
  return id;
}

function requirePermission(context: OperationContext, permission: string): void {
  if (!context.principal.permissions.has(permission)) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [permission] } });
  }
}

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export function integrationsHandlers(deps: IntegrationsDependencies, service: IntegrationService) {
  // -------------------------------------------------------------------------------------------
  // Shared steps

  async function entitled(organizationId: string, definition: DefinitionRow): Promise<boolean> {
    if (
      definition.required_entitlement &&
      !(await deps.entitlements.has(organizationId, definition.required_entitlement))
    ) {
      return false;
    }
    if (ERP_ENTITLEMENT_CATEGORIES.includes(definition.category)) {
      return deps.entitlements.has(organizationId, 'integrations.erp');
    }
    return true;
  }

  /** A definition visible in this environment: the catalog row or a custom-app row of the environment. */
  async function findDefinition(environmentId: string, key: string): Promise<DefinitionRow> {
    const rows = await db
      .select()
      .from(schema.integrationDefinition)
      .where(
        and(
          eq(schema.integrationDefinition.key, key),
          sql`(${schema.integrationDefinition.environment_id} is null or ${schema.integrationDefinition.environment_id} = ${environmentId})`,
        ),
      )
      .orderBy(sql`${schema.integrationDefinition.environment_id} nulls last`)
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound('definition_key');
    return row;
  }

  async function installedCount(definitionId: string): Promise<number> {
    const rows = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from integration_connection
      where integration_definition_id = ${definitionId} and deleted_at is null`);
    return Number(rows.rows[0]?.n ?? 0);
  }

  async function usedBy(row: ConnectionRow) {
    return deps.references.list(row.id);
  }

  async function present(row: ConnectionRow, definition?: DefinitionRow) {
    const def = definition ?? (await service.loadDefinition(row.integration_definition_id));
    return presentConnection(row, def.category, await usedBy(row));
  }

  /** Resolves the mode of a new connection (BR-F24-11, BR-F24-12). */
  function resolveMode(
    definition: DefinitionRow,
    kind: string,
    requested: 'test' | 'live' | undefined,
  ): 'test' | 'live' {
    if (kind !== 'production') {
      if (definition.category === 'payment' && !definition.supports_test_mode) {
        throw integrationError('UNSUPPORTED_IN_ENVIRONMENT', 'definition_key');
      }
      if (definition.supports_test_mode) {
        if (requested === 'live') {
          throw invalid('mode', 'live_mode_not_allowed_in_non_production');
        }
        return 'test';
      }
      return requested ?? 'live';
    }
    if (requested === 'test' && !definition.supports_test_mode) {
      throw invalid('mode', 'test_mode_not_supported');
    }
    return requested ?? 'live';
  }

  async function checkChannels(
    definition: DefinitionRow,
    environmentId: string,
    refs: readonly string[] | null | undefined,
  ): Promise<string[] | null | undefined> {
    if (refs === undefined || refs === null) return refs;
    if (!definition.is_channel_scoped && refs.length > 0) {
      throw invalid('channel_ids', 'integration_is_not_channel_scoped');
    }
    const ids = refs.map((ref) => {
      const id = decodePublicId('chn', ref);
      if (!id) throw invalid('channel_ids', 'invalid_id');
      return id;
    });
    const found = await deps.channels.existing(environmentId, ids);
    const missing = ids.find((id) => !found.has(id));
    if (missing)
      throw invalid('channel_ids', 'unknown_channel', { channel_id: channelId(missing) });
    return [...new Set(ids)];
  }

  function checkCapabilities(definition: DefinitionRow, values: readonly string[]): string[] {
    const unknown = values.find((value) => !definition.capabilities.includes(value));
    if (unknown)
      throw invalid('enabled_capabilities', 'unknown_capability', { capability: unknown });
    return [...new Set(values)];
  }

  async function checkPlanLimit(organizationId: string, environmentId: string): Promise<void> {
    const limit = await deps.entitlements.limit(organizationId, 'integrations.max_connections');
    if (limit === null) return;
    const rows = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from integration_connection
      where environment_id = ${environmentId} and deleted_at is null`);
    const current = Number(rows.rows[0]?.n ?? 0);
    if (current >= limit) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { entitlement: 'integrations.max_connections', limit, current },
      });
    }
  }

  /** The required settings the definition still lacks, or empty (§7.1 "required settings valid"). */
  function missingSettings(definition: DefinitionRow, settings: Record<string, unknown>): string[] {
    try {
      validateAgainstSchema(definition.settings_schema, settings, 'settings');
      return [];
    } catch (error) {
      if (error instanceof ApiError) {
        return error.items
          .filter((item) => item.code === 'REQUIRED')
          .map((item) => item.field ?? '');
      }
      throw error;
    }
  }

  /** Builds the credential blob and hints from submitted fields merged over the stored ones (BR-F24-02). */
  function buildCredentials(
    definition: DefinitionRow,
    previous: CredentialBlob,
    input: {
      credentials?: Record<string, unknown> | undefined;
      certificate?:
        | { format: 'pem' | 'pkcs12'; data_base64: string; passphrase?: string | undefined }
        | undefined;
    },
  ) {
    const fields = Object.fromEntries(
      Object.entries({ ...previous.fields, ...input.credentials }).filter(
        ([, value]) => value !== undefined && value !== null && value !== '',
      ),
    );
    const schemaJson = definition.credentials_schema;
    if (Object.keys(schemaJson).length > 0) {
      validateAgainstSchema(schemaJson, fields, 'credentials');
    } else if (Object.keys(fields).length > 0) {
      throw invalid('credentials', 'integration_takes_no_credentials');
    }
    let certificate = previous.certificate;
    let expiresAt: Date | null = null;
    const hint: Record<string, unknown> = credentialHints(schemaJson, fields);
    if (input.certificate) {
      if (definition.auth_type !== 'certificate') throw invalid('certificate', 'not_supported');
      const info = parseCertificate(
        input.certificate,
        deps.now(),
        definition.auth_config['requires_private_key'] === true,
      );
      certificate = {
        format: input.certificate.format,
        data_base64: input.certificate.data_base64,
        ...(input.certificate.passphrase === undefined
          ? {}
          : { passphrase: input.certificate.passphrase }),
      };
      expiresAt = info.not_after === null ? null : new Date(info.not_after);
      hint['certificate'] = info;
    } else if (certificate) {
      const info = parseCertificate(certificate, deps.now(), false);
      hint['certificate'] = info;
      expiresAt = info.not_after === null ? null : new Date(info.not_after);
    }
    if (definition.auth_type === 'certificate' && !certificate) {
      throw new ApiError({ code: 'REQUIRED', field: 'certificate' });
    }
    return { blob: { fields, certificate } satisfies CredentialBlob, hint, expiresAt };
  }

  function testResultOf(
    result: Awaited<ReturnType<IntegrationService['invoke']>>,
    mode: 'test' | 'live',
    latencyMs: number,
  ): IntegrationTestResult {
    if (!result.ok) {
      return { ok: false, account: null, warnings: [], latency_ms: latencyMs, error: result.error };
    }
    const output = result.output as {
      account: { id: string; name: string; environment?: 'sandbox' | 'production' };
      warnings: string[];
    };
    const sandbox = output.account.environment === 'sandbox';
    if (output.account.environment !== undefined && sandbox !== (mode === 'test')) {
      return {
        ok: false,
        account: null,
        warnings: [],
        latency_ms: latencyMs,
        error: {
          code: 'MODE_MISMATCH',
          message: `The credentials are for ${sandbox ? 'sandbox' : 'production'}, the connection is in ${mode} mode.`,
          retryable: false,
        },
      };
    }
    return {
      ok: true,
      account: { id: output.account.id, name: output.account.name },
      warnings: output.warnings,
      latency_ms: latencyMs,
      error: null,
    };
  }

  /** `test_connection` through the runtime, logged as `credential_test` (AC-F24-03). */
  async function probe(
    row: ConnectionRow,
    context: OperationContext,
  ): Promise<IntegrationTestResult> {
    const started = deps.now().getTime();
    const result = await service.invoke(
      row.id,
      'test_connection',
      {},
      {
        logKind: 'credential_test',
        requestId: context.requestId,
      },
    );
    return testResultOf(result, row.mode, Math.max(0, deps.now().getTime() - started));
  }

  async function setStatus(
    row: ConnectionRow,
    definition: DefinitionRow,
    to: Status,
    columns: Partial<typeof schema.integrationConnection.$inferInsert>,
    reason: string | null,
    context: OperationContext,
  ): Promise<ConnectionRow> {
    const updated = await db
      .update(schema.integrationConnection)
      .set({ ...columns, status: to, ...actorColumns(context) })
      .where(eq(schema.integrationConnection.id, row.id))
      .returning();
    const next = updated[0] ?? row;
    if (next.status !== row.status) {
      await emit(context, 'integration.connection.status_changed', row.id, {
        connection: connectionSnapshot(next, definition.category),
        from: row.status,
        to,
        reason,
      });
    }
    return next;
  }

  /**
   * The connect flow of §8.2: test the credentials, then `active` (settings complete) or `draft`.
   * A failed test leaves a new connection in `draft` with the adapter error; a connection that was
   * already active, suspended or awaiting reauthorization keeps its status (and, for an active one,
   * its previous credentials, restored by the caller).
   */
  async function validate(
    row: ConnectionRow,
    definition: DefinitionRow,
    context: OperationContext,
  ): Promise<{ row: ConnectionRow; result: IntegrationTestResult }> {
    const before = await service.loadConnection(row.id, { lock: true });
    const result = await probe(before, context);
    const fresh = await service.loadConnection(row.id, { lock: true });
    const keep: Status[] = ['active', 'suspended', 'reauthorization_required'];
    if (!result.ok) {
      const to: Status = keep.includes(before.status) ? before.status : 'draft';
      const next = await setStatus(
        fresh,
        definition,
        to,
        { status_reason: (result.error?.message ?? 'The connection test failed.').slice(0, 500) },
        result.error?.message ?? null,
        context,
      );
      return { row: next, result };
    }
    const missing = missingSettings(definition, fresh.settings);
    const now = deps.now();
    const to: Status = missing.length === 0 ? 'active' : 'draft';
    const next = await setStatus(
      fresh,
      definition,
      to,
      {
        status_reason: missing.length === 0 ? null : 'Required settings are missing.',
        external_account_id: result.account?.id ?? null,
        external_account_name: result.account?.name ?? null,
        disabled_reason: null,
        disabled_at: null,
        auth_failure_since: null,
        connected_at: fresh.connected_at ?? (to === 'active' ? now : null),
        connected_by_type: fresh.connected_by_type ?? context.principal.actor.type,
        connected_by_id: fresh.connected_by_id ?? context.principal.actor.id,
        ...(to === 'active'
          ? {
              health_status: 'healthy' as const,
              health_message: null,
              health_checked_at: now,
              consecutive_failures: 0,
            }
          : {}),
      },
      null,
      context,
    );
    return {
      row: next,
      result:
        missing.length === 0
          ? result
          : {
              ...result,
              warnings: [
                ...result.warnings,
                ...missing.map((field) => `settings_incomplete:${field}`),
              ],
            },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Definitions (F24.1)

  const definitionList = (async (input, context) => {
    const environment = environmentOf(context);
    const list = resolveList(input, DEFINITION_SPEC);
    const cursorQuery = {
      op: 'integration_definition.list',
      filter: input.filter ?? null,
      search: list.search,
      sort: list.sort,
    };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
    const conditions = [
      sql`(d.environment_id is null or d.environment_id = ${environment.id})`,
      input.include_unlisted ? sql`true` : sql`d.is_listed`,
      input.category
        ? sql`(d.category = ${input.category} or ${input.category} = any(d.secondary_categories))`
        : sql`true`,
      input.region ? sql`d.regions @> array[${input.region}]::text[]` : sql`true`,
      input.capability ? sql`d.capabilities @> array[${input.capability}]::text[]` : sql`true`,
      input.provider_type ? sql`d.provider_type = ${input.provider_type}` : sql`true`,
      input.release_stage ? sql`d.release_stage = ${input.release_stage}` : sql`true`,
      like
        ? sql`(d.name ilike ${like} or d.vendor ilike ${like} or d.key ilike ${like})`
        : sql`true`,
      predicateToSql(list.filter, DEFINITION_FILTERS),
    ];
    const base = sql.join(conditions, sql` and `);
    const found = await db.execute<DefinitionRow & { installed: string }>(sql`
      select d.*, (select count(*) from integration_connection c
                   where c.integration_definition_id = d.id and c.deleted_at is null)::text as installed
      from integration_definition d
      where ${base} and ${after ? keysetWhere(list.sort, after, DEFINITION_SORT) : sql`true`}
      order by ${orderBy(list.sort, DEFINITION_SORT)}
      limit ${list.first + 1}`);
    const page = buildPage(found.rows, list, cursorQuery, context.cursors);
    let total: number | undefined;
    if (list.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from integration_definition d where ${base}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    const items = await Promise.all(
      page.items.map(async (row) =>
        presentDefinitionSummary(rowDates(row), {
          installed: Number(row.installed),
          entitled: await entitled(environment.organizationId, row),
        }),
      ),
    );
    return {
      items,
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof integrationDefinitionList>;

  const definitionGet = (async (input, context) => {
    const environment = environmentOf(context);
    const row = await findDefinition(environment.id, input.key);
    return presentDefinition(row, {
      installed: await installedCount(row.id),
      entitled: await entitled(environment.organizationId, row),
    });
  }) satisfies OperationHandler<typeof integrationDefinitionGet>;

  // -------------------------------------------------------------------------------------------
  // Connections (F24.2)

  const connectionList = (async (input, context) => {
    const environment = environmentOf(context);
    const list = resolveList(input, CONNECTION_SPEC);
    const cursorQuery = {
      op: 'integration_connection.list',
      filter: input.filter ?? null,
      search: list.search,
      sort: list.sort,
    };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
    let channel: string | undefined;
    if (input.channel_id) {
      channel = decodePublicId('chn', input.channel_id);
      if (!channel) throw invalid('channel_id', 'invalid_id');
    }
    const conditions = [
      sql`c.environment_id = ${environment.id}`,
      input.include_deleted ? sql`true` : sql`c.deleted_at is null`,
      input.category ? sql`d.category = ${input.category}` : sql`true`,
      input.definition_key ? sql`c.definition_key = ${input.definition_key}` : sql`true`,
      input.status ? sql`c.status = ${input.status}` : sql`true`,
      input.health_status ? sql`c.health_status = ${input.health_status}` : sql`true`,
      channel ? sql`(c.channel_ids is null or ${channel}::uuid = any(c.channel_ids))` : sql`true`,
      like ? sql`(c.name ilike ${like} or c.definition_key ilike ${like})` : sql`true`,
      predicateToSql(list.filter, CONNECTION_FILTERS),
    ];
    const base = sql.join(conditions, sql` and `);
    const found = await db.execute<
      ConnectionRow & { name_key: string; category: IntegrationCategory }
    >(sql`
      select c.*, lower(c.name) as name_key, d.category
      from integration_connection c
      join integration_definition d on d.id = c.integration_definition_id
      where ${base} and ${after ? keysetWhere(list.sort, after, CONNECTION_SORT) : sql`true`}
      order by ${orderBy(list.sort, CONNECTION_SORT)}
      limit ${list.first + 1}`);
    const cursorSort = list.sort.map((key) =>
      key.field === 'name' ? { ...key, field: 'name_key' } : key,
    );
    const page = buildPage(found.rows, { ...list, sort: cursorSort }, cursorQuery, context.cursors);
    let total: number | undefined;
    if (list.includeTotal) {
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from integration_connection c
        join integration_definition d on d.id = c.integration_definition_id where ${base}`);
      total = Number(counted.rows[0]?.n ?? 0);
    }
    const items = await Promise.all(
      page.items.map(async (row) =>
        presentConnection(rowDates(row), row.category, await usedBy(row)),
      ),
    );
    return {
      items,
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof integrationConnectionList>;

  const connectionGet = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id));
    if (row.deleted_at !== null) throw notFound('id');
    return present(row);
  }) satisfies OperationHandler<typeof integrationConnectionGet>;

  const connectionCreate = (async (input, context) => {
    const environment = environmentOf(context);
    const hasCredentials =
      (input.credentials !== undefined && Object.keys(input.credentials).length > 0) ||
      input.certificate !== undefined;
    if (hasCredentials) requirePermission(context, 'integrations:manage_credentials');

    const definition = await findDefinition(environment.id, input.definition_key);
    if (definition.release_stage === 'deprecated') {
      throw invalid('definition_key', 'definition_deprecated');
    }
    if (!(await entitled(environment.organizationId, definition))) {
      throw integrationError('ENTITLEMENT_REQUIRED', 'definition_key', {
        entitlement: definition.required_entitlement ?? 'integrations.erp',
      });
    }
    const mode = resolveMode(definition, environment.kind, input.mode);
    if (!definition.allow_multiple_connections) {
      const existing = await db.execute(sql`
        select 1 from integration_connection
        where environment_id = ${environment.id} and integration_definition_id = ${definition.id}
          and deleted_at is null limit 1`);
      if (existing.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'definition_key' });
    }
    await checkPlanLimit(environment.organizationId, environment.id);
    const channels = await checkChannels(definition, environment.id, input.channel_ids);
    const settings = input.settings ?? {};
    validateAgainstSchema(definition.settings_schema, settings, 'settings', { partial: true });
    let appId: string | null = null;
    if (definition.provider_type === 'app') {
      const decoded = input.app_id === undefined ? undefined : decodePublicId('app', input.app_id);
      if (!decoded) throw new ApiError({ code: 'REQUIRED', field: 'app_id' });
      appId = decoded;
    }
    const prepared = hasCredentials
      ? buildCredentials(definition, { fields: {} }, input)
      : undefined;
    if (
      !prepared &&
      definition.auth_type !== 'none' &&
      Object.keys(definition.credentials_schema).length > 0
    ) {
      // A draft without credentials is allowed (OAuth and the wizard's first step).
    }

    let inserted: ConnectionRow | undefined;
    try {
      [inserted] = await db
        .insert(schema.integrationConnection)
        .values({
          environment_id: environment.id,
          integration_definition_id: definition.id,
          definition_key: definition.key,
          definition_version: definition.definition_version,
          name: input.name.trim(),
          status: 'draft',
          mode,
          channel_ids: channels ?? null,
          app_id: appId,
          settings,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
          ...(prepared
            ? {
                credentials_ref: sealBlob(deps.vault, prepared.blob),
                credentials_hint: prepared.hint,
                credentials_updated_at: deps.now(),
                credentials_expire_at: prepared.expiresAt,
              }
            : {}),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!inserted) throw new ApiError({ code: 'INTERNAL' });
    await emit(context, 'integration.connection.created', inserted.id, {
      connection: connectionSnapshot(inserted, definition.category),
    });

    let row: ConnectionRow = inserted;
    let testResult: IntegrationTestResult | null = null;
    if (prepared || definition.auth_type === 'none') {
      const validated = await validate(inserted, definition, context);
      row = validated.row;
      testResult = validated.result;
    }
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.create',
      action: 'create',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      after: connectionSnapshot(row, definition.category),
    });
    return { ...(await present(row, definition)), test_result: testResult };
  }) satisfies OperationHandler<typeof integrationConnectionCreate>;

  const connectionUpdate = (async (input, context) => {
    const environment = environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    assertExpectedVersion(row.version, input.expected_version);
    const definition = await service.loadDefinition(row.integration_definition_id);
    const set: Partial<typeof schema.integrationConnection.$inferInsert> = {};
    if (input.name !== undefined) set.name = input.name.trim();
    if (input.settings !== undefined) {
      validateAgainstSchema(definition.settings_schema, input.settings, 'settings', {
        partial: row.status === 'draft',
      });
      set.settings = input.settings;
      set.definition_version = definition.definition_version;
    }
    if (input.channel_ids !== undefined) {
      set.channel_ids =
        (await checkChannels(definition, environment.id, input.channel_ids)) ?? null;
    }
    if (input.enabled_capabilities !== undefined) {
      set.enabled_capabilities =
        input.enabled_capabilities === null
          ? null
          : checkCapabilities(definition, input.enabled_capabilities);
    }
    if (input.alert_muted_until !== undefined) {
      set.alert_muted_until =
        input.alert_muted_until === null ? null : new Date(input.alert_muted_until);
    }
    let updated: ConnectionRow | undefined;
    try {
      [updated] = await db
        .update(schema.integrationConnection)
        .set({ ...set, version: row.version + 1, ...actorColumns(context) })
        .where(eq(schema.integrationConnection.id, row.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!updated) throw new ApiError({ code: 'INTERNAL' });
    // A draft whose credentials already passed the test becomes active once its settings are complete (§7.1).
    if (
      updated.status === 'draft' &&
      updated.credentials_ref !== null &&
      updated.external_account_id !== null &&
      updated.disabled_reason !== 'environment_clone' &&
      missingSettings(definition, updated.settings).length === 0
    ) {
      updated = await setStatus(
        updated,
        definition,
        'active',
        {
          status_reason: null,
          connected_at: updated.connected_at ?? deps.now(),
          health_status: 'healthy',
          health_checked_at: deps.now(),
        },
        null,
        context,
      );
    }
    const changes = diffFields(row, updated, [
      'name',
      'settings',
      'channel_ids',
      'enabled_capabilities',
      'alert_muted_until',
    ]);
    await emit(
      context,
      'integration.connection.updated',
      row.id,
      { connection: connectionSnapshot(updated, definition.category) },
      changes,
    );
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.update',
      action: 'update',
      resource: { type: 'integration_connection', id: row.id, display: updated.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(updated, definition.category),
    });
    return present(updated, definition);
  }) satisfies OperationHandler<typeof integrationConnectionUpdate>;

  const connectionSetCredentials = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    assertExpectedVersion(row.version, input.expected_version);
    if (row.status === 'disabled' || row.status === 'pending_authorization') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: row.status, action: 'set_credentials' },
      });
    }
    const definition = await service.loadDefinition(row.integration_definition_id);
    if (definition.auth_type === 'none' || definition.auth_type === 'oauth2') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { reason: 'auth_type_has_no_credentials' },
      });
    }
    const previous = openBlob(deps.vault, row.credentials_ref);
    const prepared = buildCredentials(definition, previous, input);
    const stored = await db
      .update(schema.integrationConnection)
      .set({
        credentials_ref: sealBlob(deps.vault, prepared.blob),
        credentials_hint: prepared.hint,
        credentials_updated_at: deps.now(),
        credentials_expire_at: prepared.expiresAt,
        version: row.version + 1,
        ...actorColumns(context),
      })
      .where(eq(schema.integrationConnection.id, row.id))
      .returning();
    const withNew = stored[0] ?? row;
    const validated = await validate(withNew, definition, context);
    const { result } = validated;
    let after = validated.row;
    if (!result.ok && row.status === 'active') {
      // The old credentials still work: do not replace them with ones the provider rejected.
      const restored = await db
        .update(schema.integrationConnection)
        .set({
          credentials_ref: row.credentials_ref,
          credentials_hint: row.credentials_hint,
          credentials_updated_at: row.credentials_updated_at,
          credentials_expire_at: row.credentials_expire_at,
        })
        .where(eq(schema.integrationConnection.id, row.id))
        .returning();
      after = restored[0] ?? after;
    }
    if (result.ok || row.status !== 'active') {
      await emit(
        context,
        'integration.connection.updated',
        row.id,
        {
          connection: connectionSnapshot(after, definition.category),
        },
        { credentials_updated_at: [row.credentials_updated_at, after.credentials_updated_at] },
      );
    }
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.set_credentials',
      action: 'update',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(after, definition.category),
      context: { test_ok: result.ok },
    });
    return { ...(await present(after, definition)), test_result: result };
  }) satisfies OperationHandler<typeof integrationConnectionSetCredentials>;

  const connectionTest = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id));
    if (row.deleted_at !== null) throw notFound('id');
    return probe(row, context);
  }) satisfies OperationHandler<typeof integrationConnectionTest>;

  const connectionEnable = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    if (row.status !== 'disabled') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: row.status, to: 'validating' },
      });
    }
    const definition = await service.loadDefinition(row.integration_definition_id);
    if (definition.auth_type !== 'none' && row.credentials_ref === null) {
      throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'credentials_required' } });
    }
    const { row: after, result } = await validate(row, definition, context);
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.enable',
      action: 'execute',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(after, definition.category),
      ...(input.reason ? { context: { reason: input.reason } } : {}),
    });
    return { ...(await present(after, definition)), test_result: result };
  }) satisfies OperationHandler<typeof integrationConnectionEnable>;

  const connectionDisable = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    const allowed: Status[] = ['active', 'suspended', 'reauthorization_required'];
    if (!allowed.includes(row.status)) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: row.status, to: 'disabled' },
      });
    }
    const definition = await service.loadDefinition(row.integration_definition_id);
    const after = await setStatus(
      row,
      definition,
      'disabled',
      {
        status_reason: input.reason ?? null,
        disabled_reason: 'manual',
        disabled_at: deps.now(),
      },
      input.reason ?? null,
      context,
    );
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.disable',
      action: 'execute',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(after, definition.category),
      ...(input.reason ? { context: { reason: input.reason } } : {}),
    });
    return present(after, definition);
  }) satisfies OperationHandler<typeof integrationConnectionDisable>;

  const connectionRetry = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    if (row.status !== 'suspended' && row.status !== 'reauthorization_required') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: row.status, action: 'retry' },
      });
    }
    const definition = await service.loadDefinition(row.integration_definition_id);
    const { row: after, result } = await validate(row, definition, context);
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.retry',
      action: 'execute',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(after, definition.category),
      context: { test_ok: result.ok },
    });
    return { ...(await present(after, definition)), test_result: result };
  }) satisfies OperationHandler<typeof integrationConnectionRetry>;

  const connectionDelete = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    const definition = await service.loadDefinition(row.integration_definition_id);
    const references = await deps.references.list(row.id);
    if (references.length > 0 && !input.force) {
      throw new ApiError({ code: 'DEPENDENCY', details: { references } });
    }
    if (references.length > 0) await deps.references.disable(row.id, references);
    const now = deps.now();
    // BR-F24-08: secrets are destroyed at once; the row stays soft-deleted for 30 days.
    await db
      .update(schema.integrationConnection)
      .set({
        deleted_at: now,
        status: 'disabled',
        disabled_reason: 'manual',
        disabled_at: now,
        status_reason: 'Deleted.',
        credentials_ref: null,
        credentials_hint: {},
        inbound_secret_ref: null,
        inbound_token_hash: null,
        version: row.version + 1,
        ...actorColumns(context),
      })
      .where(eq(schema.integrationConnection.id, row.id))
      .returning();
    await emit(context, 'integration.connection.deleted', row.id, {
      connection_id: connectionId(row.id),
      definition_key: row.definition_key,
      forced: input.force === true && references.length > 0,
      disabled_references: references,
    });
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.delete',
      action: 'delete',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: null,
      context: { forced: input.force === true, references: references.length },
    });
    return { id: connectionId(row.id), disabled_references: references };
  }) satisfies OperationHandler<typeof integrationConnectionDelete>;

  const connectionRestore = (async (input, context) => {
    const environment = environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at === null) {
      throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'not_deleted' } });
    }
    if (deps.now().getTime() - row.deleted_at.getTime() > DELETE_RETENTION_MS) {
      throw new ApiError({ code: 'GONE' });
    }
    const definition = await service.loadDefinition(row.integration_definition_id);
    await checkPlanLimit(environment.organizationId, environment.id);
    let restored: ConnectionRow | undefined;
    try {
      [restored] = await db
        .update(schema.integrationConnection)
        .set({
          deleted_at: null,
          status: 'draft',
          status_reason: 'Credentials are required.',
          disabled_reason: null,
          disabled_at: null,
          health_status: 'unknown',
          health_message: null,
          health_state: {},
          consecutive_failures: 0,
          version: row.version + 1,
          ...actorColumns(context),
        })
        .where(eq(schema.integrationConnection.id, row.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!restored) throw new ApiError({ code: 'INTERNAL' });
    await emit(context, 'integration.connection.status_changed', row.id, {
      connection: connectionSnapshot(restored, definition.category),
      from: 'disabled',
      to: 'draft',
      reason: 'restored',
    });
    await writeAudit(deps.audit, context, {
      operation: 'integration_connection.restore',
      action: 'update',
      resource: { type: 'integration_connection', id: row.id, display: row.name },
      before: connectionSnapshot(row, definition.category),
      after: connectionSnapshot(restored, definition.category),
    });
    return present(restored, definition);
  }) satisfies OperationHandler<typeof integrationConnectionRestore>;

  const connectionConnectLink = (async (input, context) => {
    environmentOf(context);
    const base = deps.dashboardUrl.replace(/\/+$/, '');
    if (input.definition_key !== undefined) {
      return {
        url: `${base}/extensions/integrations/connect/${encodeURIComponent(input.definition_key)}`,
      };
    }
    const id = decodeConnection(input.id ?? '');
    await service.loadConnection(id);
    return { url: `${base}/extensions/integrations/${connectionId(id)}?tab=credentials` };
  }) satisfies OperationHandler<typeof integrationConnectionConnectLink>;

  const connectionHealthCheck = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id));
    return service.runHealthCheck(row.id, { requestId: context.requestId });
  }) satisfies OperationHandler<typeof integrationConnectionHealthCheck>;

  const connectionSetDebugLogging = (async (input, context) => {
    environmentOf(context);
    const row = await service.loadConnection(decodeConnection(input.id), { lock: true });
    if (row.deleted_at !== null) throw notFound('id');
    const until = input.until === null ? null : new Date(input.until);
    if (until !== null) {
      const ahead = until.getTime() - deps.now().getTime();
      if (ahead <= 0 || ahead > MAX_DEBUG_MS) throw invalid('until', 'must_be_within_24_hours');
    }
    const [updated] = await db
      .update(schema.integrationConnection)
      .set({ debug_logging_until: until, ...actorColumns(context) })
      .where(eq(schema.integrationConnection.id, row.id))
      .returning();
    return present(updated ?? row);
  }) satisfies OperationHandler<typeof integrationConnectionSetDebugLogging>;

  // -------------------------------------------------------------------------------------------
  // Logs (F24.4)

  const logList = (async (input, context) => {
    const environment = environmentOf(context);
    const connection = decodeConnection(input.connection_id, 'connection_id');
    const list = resolveList(input, LOG_SPEC);
    const cursorQuery = {
      op: 'integration_log.list',
      filter: input.filter ?? null,
      search: list.search,
      sort: list.sort,
      connection,
    };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const conditions = [
      sql`environment_id = ${environment.id}`,
      sql`connection_id = ${connection}`,
      input.kind ? sql`kind = ${input.kind}` : sql`true`,
      input.level ? sql`level = ${input.level}` : sql`true`,
      input.method ? sql`method = ${input.method}` : sql`true`,
      input.correlation_id ? sql`correlation_id = ${input.correlation_id}` : sql`true`,
      input.from ? sql`created_at >= ${new Date(input.from)}` : sql`true`,
      input.to ? sql`created_at <= ${new Date(input.to)}` : sql`true`,
      predicateToSql(list.filter, LOG_FILTERS),
    ];
    const base = sql.join(conditions, sql` and `);
    const found = await db.execute<schema.IntegrationLogRow>(sql`
      select id, connection_id, sync_job_id, kind, level, method, direction, http_method, url,
             status_code, duration_ms, error_code, error_message, provider_error_code, retryable,
             entity_type, entity_id, external_id, correlation_id, created_at
      from integration_log
      where ${base} and ${after ? keysetWhere(list.sort, after, LOG_SORT) : sql`true`}
      order by ${orderBy(list.sort, LOG_SORT)}
      limit ${list.first + 1}`);
    const page = buildPage(found.rows, list, cursorQuery, context.cursors);
    let total: number | undefined;
    if (list.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from integration_log where ${base}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    return {
      items: page.items.map((row) => presentLog(rowDates(row))),
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof integrationLogList>;

  const logGet = (async (input, context) => {
    const environment = environmentOf(context);
    const id = decodePublicId('ilg', input.id);
    if (!id) throw notFound('id');
    const rows = await db
      .select()
      .from(schema.integrationLog)
      .where(
        and(
          eq(schema.integrationLog.id, id),
          eq(schema.integrationLog.environment_id, environment.id),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound('id');
    // BR-F24-60: personal data is masked unless the caller may read payloads and customers.
    const mayReadPii =
      context.principal.permissions.has('integrations:read_payloads') &&
      context.principal.permissions.has('customers:read');
    const show = (value: Record<string, unknown> | null) =>
      value === null ? null : mayReadPii ? value : (maskPii(value) as Record<string, unknown>);
    return { ...presentLog(row), request: show(row.request), response: show(row.response) };
  }) satisfies OperationHandler<typeof integrationLogGet>;

  return {
    definitionList,
    definitionGet,
    connectionList,
    connectionGet,
    connectionCreate,
    connectionUpdate,
    connectionSetCredentials,
    connectionTest,
    connectionEnable,
    connectionDisable,
    connectionRetry,
    connectionDelete,
    connectionRestore,
    connectionConnectLink,
    connectionHealthCheck,
    connectionSetDebugLogging,
    logList,
    logGet,
  };
}

function presentLog(row: Omit<schema.IntegrationLogRow, 'request' | 'response'>) {
  return {
    id: logId(row.id),
    connection_id: connectionId(row.connection_id),
    sync_job_id: row.sync_job_id === null ? null : encodePublicId('isj', row.sync_job_id),
    kind: row.kind,
    level: row.level,
    method: row.method,
    direction: row.direction,
    http_method: row.http_method,
    url: row.url,
    status_code: row.status_code,
    duration_ms: row.duration_ms,
    error_code: row.error_code,
    error_message: row.error_message,
    provider_error_code: row.provider_error_code,
    retryable: row.retryable,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    external_id: row.external_id,
    correlation_id: row.correlation_id,
    created_at: new Date(row.created_at).toISOString(),
  };
}

/** Raw `db.execute` rows carry timestamps as strings in some drivers; make them Dates again. */
function rowDates<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  for (const [key, value] of Object.entries(out)) {
    if (key.endsWith('_at') || key.endsWith('_until')) {
      if (typeof value === 'string') out[key] = new Date(value);
    }
  }
  return out as T;
}

export { enabledCapabilities };
