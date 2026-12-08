import {
  ApiError,
  assertExpectedVersion,
  paymentError,
  resolveList,
  type ListSpec,
  type PaymentGateway,
  type paymentGatewayCreate,
  type paymentGatewayDelete,
  type paymentGatewayDisable,
  type paymentGatewayEnable,
  type paymentGatewayGet,
  type paymentGatewayList,
  type paymentGatewayUpdate,
} from '@commerce/contracts';
import { randomBytes } from 'node:crypto';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { MONRI_CAPABILITIES, MONRI_METHOD_TYPES } from '../integrations/connectors/monri.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { webhookUrl } from './connectors.js';
import { cleanManualSettings, MANUAL_CAPABILITIES } from './manual-settings.js';
import type { PaymentsDependencies } from './ports.js';
import {
  actorColumns,
  appId,
  createdColumns,
  cpyId,
  chnId,
  emitPayment,
  findGateway,
  conId,
  idList,
  iso,
  pgCode,
  pgcId,
  uuidOf,
  type GatewayRow,
} from './support.js';

// F16 §5.1, §6.1, §9.3 payment gateways (slice F16.1): CRUD of manual (offline) gateways, test-mode
// rules (BR-F16-01, §8.14), disable/enable (BR-F16-04) and soft delete.

type CreateInput = Parameters<OperationHandler<typeof paymentGatewayCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof paymentGatewayUpdate>>[0];

export const GATEWAY_CHANGE_FIELDS = [
  'name',
  'mode',
  'status',
  'status_reason',
  'supported_method_types',
  'supported_currencies',
  'capabilities',
  'flow_override',
  'capture_trigger_override',
  'authorization_validity_hours',
  'config',
  'manual_settings',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    kind: ['eq', 'in'],
    provider_key: ['eq', 'in'],
    mode: ['eq'],
    status: ['eq', 'in'],
    name: ['eq', 'contains', 'starts_with'],
  },
  sortable: ['name', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'pgc' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  kind: { expr: sql`kind`, type: 'text' },
  provider_key: { expr: sql`provider_key`, type: 'text' },
  mode: { expr: sql`mode`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** The admin shape of gateways (§9.3: secrets masked). */
export async function presentGateways(
  rows: readonly GatewayRow[],
  deps?: Pick<PaymentsDependencies, 'platformDomain'>,
): Promise<PaymentGateway[]> {
  if (rows.length === 0) return [];
  const counts = await db.execute<{ gateway_config_id: string; n: string }>(
    sql`select gateway_config_id, count(*)::text as n from channel_payment_method
      where gateway_config_id in (${idList(rows.map((row) => row.id))}) group by gateway_config_id`,
  );
  const countOf = new Map(counts.rows.map((row) => [row.gateway_config_id, Number(row.n)]));
  const urls = new Map<string, string | null>();
  for (const row of rows) {
    urls.set(
      row.id,
      row.kind === 'connector' && deps
        ? await webhookUrl(deps, row.environment_id, pgcId(row.id), row.webhook_endpoint_token)
        : null,
    );
  }
  return rows.map((row) => ({
    id: pgcId(row.id),
    name: row.name,
    kind: row.kind,
    provider_key: row.provider_key,
    integration_connection_id: row.integration_connection_id
      ? conId(row.integration_connection_id)
      : null,
    app_id: row.app_id ? appId(row.app_id) : null,
    app_gateway_id: row.app_gateway_id,
    mode: row.mode,
    status: row.status,
    status_reason: row.status_reason,
    supported_method_types: row.supported_method_types,
    supported_currencies: row.supported_currencies,
    capabilities: row.capabilities,
    flow_override: row.flow_override,
    capture_trigger_override: row.capture_trigger_override,
    authorization_validity_hours: row.authorization_validity_hours,
    config: row.config,
    webhook_url: urls.get(row.id) ?? null,
    has_webhook_signing_secret: row.webhook_signing_secret_ref !== null,
    manual_settings: row.manual_settings,
    health_status: row.health_status,
    last_health_check_at: iso(row.last_health_check_at),
    last_error: row.last_error,
    channel_method_count: countOf.get(row.id) ?? 0,
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at) as string,
    updated_at: iso(row.updated_at) as string,
  }));
}

export async function presentGateway(
  row: GatewayRow,
  deps?: Pick<PaymentsDependencies, 'platformDomain'>,
): Promise<PaymentGateway> {
  const [presented] = await presentGateways([row], deps);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  return presented;
}

/** The event payload: the admin shape without private metadata. */
export function gatewayEventData(
  gateway: PaymentGateway,
): Omit<PaymentGateway, 'private_metadata'> {
  /* eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events */
  const { private_metadata: _p, ...rest } = gateway;
  return rest;
}

/** BR-F16-01 / §8.14: live mode only in the production environment. */
export function assertModeAllowed(context: OperationContext, mode: string): void {
  if (mode === 'live' && environmentOf(context).kind !== 'production') {
    throw paymentError('LIVE_MODE_NOT_ALLOWED', 'mode');
  }
}

async function nameTaken(environmentId: string, name: string, ignoreId?: string) {
  const rows = await db.execute(sql`select 1 from payment_gateway_config
    where environment_id = ${environmentId} and deleted_at is null and lower(name) = lower(${name})
    ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
  return rows.rows.length > 0;
}

async function checkCurrencies(codes: readonly string[], field: string): Promise<string[]> {
  const wanted = [...new Set(codes.map((code) => code.toUpperCase()))];
  if (wanted.length === 0) return [];
  const rows = await db.execute<{ code: string }>(
    sql`select code from currency where code in (${sql.join(
      wanted.map((code) => sql`${code}`),
      sql`, `,
    )})`,
  );
  const known = new Set(rows.rows.map((row) => row.code));
  const missing = wanted.filter((code) => !known.has(code));
  if (missing.length > 0) {
    throw new ApiError({ code: 'INVALID_REFERENCE', field, details: { currencies: missing } });
  }
  return wanted;
}

function cleanName(name: string): string {
  const text = name.normalize('NFC').trim();
  if (text.length < 1 || text.length > 100) throw invalid('name', 'invalid_length');
  return text;
}

/** A manual (offline) gateway: one offline method type and the manual capabilities (BR-F16-05). */
function manualDeclared(input: CreateInput) {
  if (!input.manual_settings) throw new ApiError({ code: 'REQUIRED', field: 'manual_settings' });
  if (input.app_id || input.app_gateway_id) throw invalid('app_id', 'app_gateways_only');
  return {
    kind: 'manual' as const,
    provider_key: 'manual',
    supported_method_types: [input.manual_settings.method_type],
    capabilities: { ...MANUAL_CAPABILITIES },
    manual_settings: cleanManualSettings(input.manual_settings),
  };
}

const OFFLINE_TYPES = new Set<string>([
  'bank_transfer',
  'cash_on_delivery',
  'cash_on_pickup',
  'invoice',
  'other_offline',
]);

/**
 * An app gateway (F16.3): the app and its gateway id, with the method types and capabilities the
 * app declares (from input until F04 app manifests carry them).
 */
function appDeclared(input: CreateInput) {
  const app = input.app_id ? uuidOf('app', input.app_id) : undefined;
  if (app === undefined) throw new ApiError({ code: 'REQUIRED', field: 'app_id' });
  if (!input.app_gateway_id) throw new ApiError({ code: 'REQUIRED', field: 'app_gateway_id' });
  if (input.manual_settings) throw invalid('manual_settings', 'manual_gateways_only');
  const types = [...new Set(input.supported_method_types ?? [])];
  if (types.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'supported_method_types' });
  if (types.some((type) => OFFLINE_TYPES.has(type))) {
    throw invalid('supported_method_types', 'offline_types_manual_only');
  }
  const capabilities = input.capabilities ?? {};
  if (JSON.stringify(capabilities).length > 8192) throw invalid('capabilities', 'too_large');
  return {
    kind: 'app' as const,
    provider_key: (input.provider_key ?? 'app').trim(),
    app_id: app,
    app_gateway_id: input.app_gateway_id.trim(),
    supported_method_types: types,
    capabilities,
    manual_settings: null,
  };
}

/** F16 §5.1.2 profiles of the built-in connectors: method types and capabilities (F24 §9.9). */
const CONNECTOR_PROFILES: Partial<
  Record<
    string,
    {
      methodTypes: readonly string[];
      defaultTypes: string[];
      capabilities: Record<string, unknown>;
    }
  >
> = {
  monri: {
    methodTypes: MONRI_METHOD_TYPES,
    defaultTypes: ['card'],
    capabilities: MONRI_CAPABILITIES,
  },
};

/** 32 base62 characters: the secret path segment of the webhook URL (§5.1). */
export function newWebhookToken(): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let token = '';
  while (token.length < 32) {
    for (const byte of randomBytes(48)) {
      if (byte < 248 && token.length < 32) token += alphabet[byte % 62] ?? '';
    }
  }
  return token;
}

const TRANSIENT = new Set(['TIMEOUT', 'UNAVAILABLE', 'RATE_LIMITED']);

/**
 * A connector gateway (F16.4): an F24 connection of category `payment` whose mode matches the
 * gateway's, checked with `test_connection` (§8.14: CREDENTIALS_MODE_MISMATCH | CREDENTIALS_INVALID).
 */
async function connectorDeclared(
  deps: PaymentsDependencies,
  input: CreateInput,
  mode: 'test' | 'live',
) {
  if (!input.integration_connection_id) {
    throw new ApiError({ code: 'REQUIRED', field: 'integration_connection_id' });
  }
  if (input.manual_settings) throw invalid('manual_settings', 'manual_gateways_only');
  if (input.app_id || input.app_gateway_id) throw invalid('app_id', 'app_gateways_only');
  const connection = uuidOf('con', input.integration_connection_id);
  const info = connection === undefined ? null : await deps.connectors.describe(connection);
  if (connection === undefined || !info || info.category !== 'payment') {
    throw new ApiError({ code: 'INVALID_REFERENCE', field: 'integration_connection_id' });
  }
  if (info.mode !== mode) {
    throw paymentError('CREDENTIALS_MODE_MISMATCH', 'integration_connection_id', {
      connection_mode: info.mode,
      mode,
    });
  }
  const tested = await deps.connectors.invoke(connection, 'test_connection', {});
  if (!tested.ok) {
    if (tested.error.code === 'MODE_MISMATCH') {
      throw paymentError('CREDENTIALS_MODE_MISMATCH', 'integration_connection_id');
    }
    if (!TRANSIENT.has(tested.error.code)) {
      throw paymentError('CREDENTIALS_INVALID', 'integration_connection_id', {
        provider_error: tested.error.code,
      });
    }
  } else {
    const account = (tested.output as { account?: { environment?: string } }).account;
    const environment = account?.environment;
    if (
      (environment === 'production' && mode === 'test') ||
      (environment === 'sandbox' && mode === 'live')
    ) {
      throw paymentError('CREDENTIALS_MODE_MISMATCH', 'integration_connection_id');
    }
  }
  const profile = CONNECTOR_PROFILES[info.definitionKey];
  const types = [...new Set(input.supported_method_types ?? profile?.defaultTypes ?? [])];
  if (types.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'supported_method_types' });
  if (profile && types.some((type) => !profile.methodTypes.includes(type))) {
    throw invalid('supported_method_types', 'not_offered_by_provider', {
      allowed: profile.methodTypes,
    });
  }
  return {
    declared: {
      kind: 'connector' as const,
      provider_key: info.definitionKey,
      integration_connection_id: connection,
      supported_method_types: types,
      capabilities: profile ? { ...profile.capabilities } : (input.capabilities ?? {}),
      manual_settings: null,
      webhook_endpoint_token: newWebhookToken(),
      health_status: tested.ok ? ('healthy' as const) : ('unknown' as const),
      last_health_check_at: tested.ok ? new Date() : null,
    },
    currencies: info.supportedCurrencies,
  };
}

function checkConfig(config: Record<string, unknown> | undefined): void {
  if (config !== undefined && JSON.stringify(config).length > 32_768) {
    throw invalid('config', 'too_large', { max_bytes: 32_768 });
  }
}

/**
 * What still ties a gateway down (BR-F16-04): transactions with an open authorization or a pending
 * amount. The ledger (F16.2) owns the answer.
 */
export type GatewayDeleteBlockers = (gatewayId: string) => Promise<{ transactions: number }>;

export function gatewayHandlers(
  deps: PaymentsDependencies,
  blockers: GatewayDeleteBlockers = () => Promise.resolve({ transactions: 0 }),
) {
  async function reload(id: string): Promise<GatewayRow> {
    const [row] = await db
      .select()
      .from(schema.paymentGatewayConfig)
      .where(eq(schema.paymentGatewayConfig.id, id))
      .limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<GatewayRow> {
    const environment = environmentOf(context);
    const name = cleanName(input.name);
    checkConfig(input.config);
    // §8.14: without a mode, gateways follow the environment (test outside production).
    const mode = input.mode ?? (environment.kind === 'production' ? 'live' : 'test');
    assertModeAllowed(context, mode);
    let defaultCurrencies: readonly string[] = [];
    let declared;
    if (input.kind === 'connector') {
      const connector = await connectorDeclared(deps, input, mode);
      defaultCurrencies = connector.currencies;
      declared = connector.declared;
    } else declared = input.kind === 'app' ? appDeclared(input) : manualDeclared(input);
    if (await nameTaken(environment.id, name)) {
      throw new ApiError({ code: 'UNIQUE', field: 'name' });
    }
    if (declared.kind === 'app') {
      const taken = await db.execute(sql`select 1 from payment_gateway_config
        where app_id = ${declared.app_id} and app_gateway_id = ${declared.app_gateway_id}
          and deleted_at is null limit 1`);
      if (taken.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'app_gateway_id' });
    }
    const currencies = await checkCurrencies(
      input.supported_currencies ?? defaultCurrencies,
      'supported_currencies',
    );
    let row: GatewayRow | undefined;
    try {
      [row] = await db
        .insert(schema.paymentGatewayConfig)
        .values({
          id: newId(),
          environment_id: environment.id,
          name,
          ...declared,
          mode,
          status: 'active',
          supported_currencies: currencies,
          flow_override: input.flow_override ?? null,
          capture_trigger_override: input.capture_trigger_override ?? null,
          authorization_validity_hours: input.authorization_validity_hours ?? null,
          config: input.config ?? {},
          ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          ...(input.private_metadata === undefined
            ? {}
            : { private_metadata: input.private_metadata }),
          ...createdColumns(context),
        })
        .returning();
    } catch (error) {
      if (pgCode(error) === '23505') {
        const constraint = (error as { cause?: { constraint?: string } }).cause?.constraint;
        throw new ApiError({
          code: 'UNIQUE',
          field: constraint === 'ux_pgc_app' ? 'app_gateway_id' : 'name',
        });
      }
      throw error;
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: 'payment_gateway.create',
      action: 'create',
      resource: { type: 'payment_gateway_config', id: row.id, display: row.name },
      after: row,
    });
    await emit(
      context,
      'payment.gateway.created',
      row.id,
      gatewayEventData(await presentGateway(row, deps)),
    );
    return row;
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<GatewayRow> {
    const environment = environmentOf(context);
    const current = await findGateway(environment.id, input.id, { lock: true, field: 'id' });
    if (input.expected_version !== undefined) {
      assertExpectedVersion(current.version, input.expected_version);
    }
    const changes: Partial<typeof schema.paymentGatewayConfig.$inferInsert> = {};
    if (input.name !== undefined) {
      const name = cleanName(input.name);
      if (
        name.toLowerCase() !== current.name.toLowerCase() &&
        (await nameTaken(environment.id, name, current.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'name' });
      }
      changes.name = name;
    }
    if (input.mode !== undefined) {
      assertModeAllowed(context, input.mode);
      if (current.kind === 'connector' && input.mode !== current.mode) {
        // A connector's mode follows its connection's credentials (§8.14).
        throw paymentError('CREDENTIALS_MODE_MISMATCH', 'mode');
      }
      changes.mode = input.mode;
    }
    if (input.manual_settings !== undefined) {
      if (current.kind !== 'manual') throw invalid('manual_settings', 'manual_gateways_only');
      const manual = cleanManualSettings(input.manual_settings);
      const before = current.supported_method_types[0];
      if (before !== undefined && before !== input.manual_settings.method_type) {
        const used = await db.execute(
          sql`select 1 from channel_payment_method where gateway_config_id = ${current.id} limit 1`,
        );
        if (used.rows.length > 0) {
          throw invalid('manual_settings.method_type', 'method_type_in_use');
        }
      }
      changes.manual_settings = manual;
      changes.supported_method_types = [input.manual_settings.method_type];
    }
    if (input.supported_method_types !== undefined || input.capabilities !== undefined) {
      if (current.kind === 'connector' && input.capabilities === undefined) {
        const profile = CONNECTOR_PROFILES[current.provider_key];
        const types = [...new Set(input.supported_method_types ?? [])];
        if (
          types.length === 0 ||
          (profile && types.some((t) => !profile.methodTypes.includes(t)))
        ) {
          throw invalid('supported_method_types', 'not_offered_by_provider');
        }
        changes.supported_method_types = types;
      } else if (current.kind !== 'app') {
        throw invalid('capabilities', 'declared_by_provider');
      } else if (input.supported_method_types !== undefined) {
        const types = [...new Set(input.supported_method_types)];
        if (types.some((type) => OFFLINE_TYPES.has(type))) {
          throw invalid('supported_method_types', 'offline_types_manual_only');
        }
        changes.supported_method_types = types;
      }
      if (input.capabilities !== undefined) changes.capabilities = input.capabilities;
    }
    if (input.flow_override !== undefined) changes.flow_override = input.flow_override;
    if (input.capture_trigger_override !== undefined) {
      changes.capture_trigger_override = input.capture_trigger_override;
    }
    if (input.authorization_validity_hours !== undefined) {
      changes.authorization_validity_hours = input.authorization_validity_hours;
    }
    if (input.config !== undefined) {
      checkConfig(input.config);
      changes.config = input.config;
    }
    if (input.supported_currencies !== undefined) {
      changes.supported_currencies = await checkCurrencies(
        input.supported_currencies,
        'supported_currencies',
      );
    }
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;
    return applyChanges(current, changes, context, 'payment_gateway.update');
  }

  async function applyChanges(
    current: GatewayRow,
    changes: Partial<typeof schema.paymentGatewayConfig.$inferInsert>,
    context: OperationContext,
    operation: string,
  ): Promise<GatewayRow> {
    const candidate = { ...current, ...changes };
    const diff = diffFields(current, candidate, GATEWAY_CHANGE_FIELDS);
    if (Object.keys(diff).length === 0 && changes.private_metadata === undefined) return current;
    const [updated] = await db
      .update(schema.paymentGatewayConfig)
      .set({
        ...changes,
        version: sql`${schema.paymentGatewayConfig.version} + 1`,
        updated_at: new Date(),
        ...actorColumns(context),
      })
      .where(eq(schema.paymentGatewayConfig.id, current.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'payment_gateway_config', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    if (Object.keys(diff).length > 0) {
      await emit(
        context,
        'payment.gateway.updated',
        updated.id,
        gatewayEventData(await presentGateway(updated, deps)),
        diff,
      );
    }
    return updated;
  }

  async function setStatus(
    ref: string,
    status: 'active' | 'disabled',
    reason: string | null | undefined,
    context: OperationContext,
    operation: string,
  ): Promise<GatewayRow> {
    const environment = environmentOf(context);
    const current = await findGateway(environment.id, ref, { lock: true, field: 'id' });
    if (current.status === status) return current;
    return applyChanges(
      current,
      { status, status_reason: status === 'active' ? null : (reason?.trim() ?? null) },
      context,
      operation,
    );
  }

  return {
    create: (async (input, context) =>
      presentGateway(await createOne(input, context), deps)) satisfies OperationHandler<
      typeof paymentGatewayCreate
    >,

    update: (async (input, context) =>
      presentGateway(await updateOne(input, context), deps)) satisfies OperationHandler<
      typeof paymentGatewayUpdate
    >,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return presentGateway(await findGateway(environment.id, input.id, { field: 'id' }), deps);
    }) satisfies OperationHandler<typeof paymentGatewayGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'payment_gateway.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const base = sql`environment_id = ${environment.id} and deleted_at is null
        and ${predicateToSql(list.filter, FILTER_COLUMNS)}
        and ${like ? sql`(name ilike ${like} or provider_key ilike ${like})` : sql`true`}`;
      const found = await db.execute<{
        id: string;
        name_key: string;
        created_at: string;
        updated_at: string;
      }>(sql`select id, lower(name) as name_key, created_at, updated_at from payment_gateway_config
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)} limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from payment_gateway_config where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.paymentGatewayConfig)
              .where(sql`${schema.paymentGatewayConfig.id} in (${idList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is GatewayRow => row !== undefined);
      return {
        items: await presentGateways(ordered, deps),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof paymentGatewayList>,

    disable: (async (input, context) =>
      presentGateway(
        await setStatus(input.id, 'disabled', input.reason, context, 'payment_gateway.disable'),
        deps,
      )) satisfies OperationHandler<typeof paymentGatewayDisable>,

    enable: (async (input, context) =>
      presentGateway(
        await setStatus(input.id, 'active', input.reason, context, 'payment_gateway.enable'),
        deps,
      )) satisfies OperationHandler<typeof paymentGatewayEnable>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findGateway(environment.id, input.id, { lock: true, field: 'id' });
      const blocking = await blockers(current.id);
      if (blocking.transactions > 0) {
        throw new ApiError({
          code: 'DEPENDENCY',
          field: 'id',
          details: { blockers: [{ type: 'payment_transaction', count: blocking.transactions }] },
        });
      }
      const methods = await db
        .delete(schema.channelPaymentMethod)
        .where(eq(schema.channelPaymentMethod.gateway_config_id, current.id))
        .returning();
      await db
        .update(schema.paymentGatewayConfig)
        .set({
          deleted_at: new Date(),
          status: 'disabled',
          webhook_endpoint_token: null,
          version: sql`${schema.paymentGatewayConfig.version} + 1`,
          updated_at: new Date(),
          ...actorColumns(context),
        })
        .where(eq(schema.paymentGatewayConfig.id, current.id));
      await writeAudit(deps.audit, context, {
        operation: 'payment_gateway.delete',
        action: 'delete',
        resource: { type: 'payment_gateway_config', id: current.id, display: current.name },
        before: current,
        context: { removed_channel_methods: methods.length },
      });
      for (const method of methods) {
        await emitPayment(
          context,
          'channel_payment_method.updated',
          method.id,
          {
            channel_id: chnId(method.channel_id),
            method_id: cpyId(method.id),
            action: 'deleted',
            gateway_id: pgcId(current.id),
            method_type: method.method_type,
            changes: [],
          },
          { channelId: method.channel_id },
        );
      }
      await emit(context, 'payment.gateway.deleted', current.id, {
        id: pgcId(current.id),
        name: current.name,
        kind: current.kind,
        provider_key: current.provider_key,
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof paymentGatewayDelete>,

    reload,
  };
}
