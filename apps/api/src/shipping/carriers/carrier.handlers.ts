import {
  ApiError,
  assertExpectedVersion,
  CUSTOM_APP_CARRIER,
  decodePublicId,
  encodePublicId,
  MAX_CARRIER_ACCOUNTS,
  resolveList,
  shippingError,
  type carrierAccountCreate,
  type carrierAccountDelete,
  type carrierAccountGet,
  type carrierAccountList,
  type carrierAccountTest,
  type carrierAccountUpdate,
  type CarrierService,
  type ListSpec,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../../attributes/support.js';
import type { OperationContext, OperationHandler } from '../../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../../lists/index.js';
import type { ShippingDependencies } from '../ports.js';
import { accountEventData, presentAccounts } from './present.js';
import { mergeServices, type CarrierBinding, type CarrierError } from './runtime.js';

// F17 §9.4 carrier accounts (slice F17.7): connect (bind an F24 connection or an app), update
// services and defaults, test (validate credentials, health), delete (blocked by methods).

type AccountRow = schema.CarrierAccountRow;

const LIST_SPEC: ListSpec = {
  filters: {
    carrier: ['eq', 'in'],
    is_active: ['eq'],
    health_status: ['eq', 'in'],
    mode: ['eq'],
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
  id: { expr: sql`id`, type: 'uuid', prefix: 'cra' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  carrier: { expr: sql`carrier`, type: 'text' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  health_status: { expr: sql`health_status`, type: 'text' },
  mode: { expr: sql`mode`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
};

export const ACCOUNT_CHANGE_FIELDS = [
  'name',
  'account_number',
  'is_active',
  'services',
  'capabilities',
  'default_label_format',
  'default_label_size',
  'sender_address_source',
  'custom_sender_address',
  'dim_divisor',
  'tracking_poll_interval_minutes',
  'rate_cache_ttl_seconds',
  'metadata',
] as const;

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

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

/** The API error of a carrier failure while connecting or testing (§9.4 errors). */
export function carrierFailure(error: CarrierError): ApiError {
  const details = { adapter_code: error.adapter_code, message: error.message };
  switch (error.code) {
    case 'CARRIER_AUTH_FAILED':
      return shippingError('CARRIER_AUTH_FAILED', undefined, details);
    case 'CAPABILITY_NOT_SUPPORTED':
      return shippingError('CAPABILITY_NOT_SUPPORTED', undefined, details);
    case 'CARRIER_RATE_LIMITED':
    case 'CARRIER_SERVICE_UNAVAILABLE':
    case 'CARRIER_UNAVAILABLE':
    case 'CARRIER_VALIDATION':
      return shippingError('CARRIER_UNAVAILABLE', undefined, details);
  }
}

export function carrierHandlers(deps: ShippingDependencies) {
  const runtime = deps.carriers;

  async function findAccount(
    environmentId: string,
    reference: string,
    options: { lock?: boolean } = {},
  ): Promise<AccountRow> {
    const id = decodePublicId('cra', reference);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.carrierAccount)
      .where(sql`${schema.carrierAccount.id} = ${id} and environment_id = ${environmentId}`)
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  const present = async (row: AccountRow) => {
    const [out] = await presentAccounts([row]);
    if (!out) throw new ApiError({ code: 'INTERNAL' });
    return out;
  };

  /** The binding of a new account (§5.12 `carrier`, `integration_connection_id`, `app_id`, `mode`). */
  async function resolveBinding(
    input: Parameters<OperationHandler<typeof carrierAccountCreate>>[0],
    context: OperationContext,
  ): Promise<CarrierBinding> {
    const environment = environmentOf(context);
    const production = environment.kind === 'production';
    if (!production && input.mode === 'live') {
      throw invalid('mode', 'live_mode_not_allowed_in_non_production');
    }
    const custom = input.custom_sender_address ?? null;
    if (input.carrier === CUSTOM_APP_CARRIER || (input.app_id ?? null) !== null) {
      if (input.carrier !== undefined && input.carrier !== CUSTOM_APP_CARRIER) {
        throw invalid('app_id', 'only_for_custom_app');
      }
      if ((input.integration_connection_id ?? null) !== null) {
        throw invalid('integration_connection_id', 'not_for_custom_app');
      }
      const appRef = input.app_id ?? null;
      if (appRef === null) throw invalid('app_id', 'required_for_custom_app');
      const appId =
        decodePublicId('app', appRef) ?? (/^[0-9a-f-]{36}$/i.test(appRef) ? appRef : undefined);
      if (appId === undefined) throw notFound('app_id');
      return {
        id: null,
        carrier: CUSTOM_APP_CARRIER,
        integration_connection_id: null,
        app_id: appId,
        mode: production ? (input.mode ?? 'live') : 'test',
        custom_sender_address: custom,
      };
    }
    const reference = input.integration_connection_id ?? null;
    if (reference === null) throw invalid('integration_connection_id', 'required');
    const connectionId = decodePublicId('con', reference);
    if (connectionId === undefined) throw notFound('integration_connection_id');
    const info = await runtime.connectorInfo(connectionId);
    if (!info) throw notFound('integration_connection_id');
    if (info.category !== 'shipping' || info.status !== 'active') {
      throw shippingError('CARRIER_CONNECTION_INVALID', 'integration_connection_id', {
        category: info.category,
        status: info.status,
      });
    }
    if (input.carrier !== undefined && input.carrier !== info.definitionKey) {
      throw invalid('carrier', 'carrier_does_not_match_connection', {
        connection_carrier: info.definitionKey,
      });
    }
    const mode = production ? (input.mode ?? info.mode) : 'test';
    if (mode !== info.mode) {
      throw shippingError('CARRIER_CONNECTION_INVALID', 'mode', { connection_mode: info.mode });
    }
    return {
      id: null,
      carrier: info.definitionKey,
      integration_connection_id: connectionId,
      app_id: null,
      mode,
      custom_sender_address: custom,
    };
  }

  type Settings = Partial<typeof schema.carrierAccount.$inferInsert>;

  /** The settings shared by create and update (§5.12), checked against the merged sender rule. */
  function settingsOf(
    input:
      | Parameters<OperationHandler<typeof carrierAccountUpdate>>[0]
      | Parameters<OperationHandler<typeof carrierAccountCreate>>[0],
  ): Settings {
    const out: Settings = {};
    if (input.name !== undefined) {
      const name = input.name.normalize('NFC').trim();
      if (name.length < 1 || name.length > 100) throw invalid('name', 'invalid_length');
      out.name = name;
    }
    if (input.account_number !== undefined)
      out.account_number = input.account_number?.trim() || null;
    if (input.is_active !== undefined) out.is_active = input.is_active;
    if (input.default_label_format !== undefined)
      out.default_label_format = input.default_label_format;
    if (input.default_label_size !== undefined) out.default_label_size = input.default_label_size;
    if (input.sender_address_source !== undefined)
      out.sender_address_source = input.sender_address_source;
    if (input.custom_sender_address !== undefined)
      out.custom_sender_address = input.custom_sender_address;
    if (input.dim_divisor !== undefined) out.dim_divisor = input.dim_divisor;
    if (input.tracking_poll_interval_minutes !== undefined)
      out.tracking_poll_interval_minutes = input.tracking_poll_interval_minutes;
    if (input.rate_cache_ttl_seconds !== undefined)
      out.rate_cache_ttl_seconds = input.rate_cache_ttl_seconds;
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  function checkMerged(row: {
    sender_address_source: string;
    custom_sender_address: Record<string, unknown> | null;
    default_label_format: string;
    capabilities: { label_formats: string[] };
  }): void {
    if (row.sender_address_source === 'custom' && row.custom_sender_address === null) {
      throw invalid('custom_sender_address', 'required_for_custom_source');
    }
    if (row.sender_address_source !== 'custom' && row.custom_sender_address !== null) {
      throw invalid('custom_sender_address', 'only_for_custom_source');
    }
    if (!row.capabilities.label_formats.includes(row.default_label_format)) {
      throw invalid('default_label_format', 'format_not_supported', {
        supported: row.capabilities.label_formats,
      });
    }
  }

  /** Applies `services` patches by code (§5.12.1). */
  function patchServices(
    current: readonly CarrierService[],
    patches: Parameters<OperationHandler<typeof carrierAccountUpdate>>[0]['services'],
  ): CarrierService[] {
    if (!patches) return [...current];
    const byCode = new Map(current.map((service) => [service.code, { ...service }]));
    patches.forEach((patch, index) => {
      const service = byCode.get(patch.code);
      if (!service) {
        throw shippingError('CARRIER_SERVICE_UNKNOWN', `services.${String(index)}.code`, {
          code: patch.code,
        });
      }
      if (patch.enabled !== undefined) service.enabled = patch.enabled;
      if (patch.default_package_id !== undefined) {
        if (patch.default_package_id !== null && !patch.default_package_id.startsWith('pkg_')) {
          throw invalid(`services.${String(index)}.default_package_id`, 'invalid_id');
        }
        service.default_package_id = patch.default_package_id;
      }
    });
    return current.map((service) => byCode.get(service.code) ?? service);
  }

  const bindingOf = (row: AccountRow): CarrierBinding => ({
    id: row.id,
    carrier: row.carrier,
    integration_connection_id: row.integration_connection_id,
    app_id: row.app_id,
    mode: row.mode,
    custom_sender_address: row.custom_sender_address,
  });

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'carrier_account.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like ? sql`(name ilike ${like} or carrier ilike ${like})` : sql`true`;
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<{
        id: string;
        name_key: string;
        created_at: string;
        updated_at: string;
      }>(sql`
        select id, lower(name) as name_key, created_at, updated_at from carrier_account
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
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
          sql`select count(*)::text as n from carrier_account where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.carrierAccount)
              .where(
                sql`${schema.carrierAccount.id} in (${sql.join(
                  ids.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})`,
              );
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is AccountRow => row !== undefined);
      return {
        items: await presentAccounts(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof carrierAccountList>,

    get: (async (input, context) =>
      present(await findAccount(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof carrierAccountGet
    >,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = settingsOf(input);
      if (settings.name === undefined) throw invalid('name', 'required');
      const count = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from carrier_account where environment_id = ${environment.id}`,
      );
      if (Number(count.rows[0]?.n ?? 0) >= MAX_CARRIER_ACCOUNTS) {
        throw invalid('name', 'carrier_account_limit', { max: MAX_CARRIER_ACCOUNTS });
      }
      const taken = await db.execute(
        sql`select 1 from carrier_account where environment_id = ${environment.id}
              and lower(name) = lower(${settings.name}) limit 1`,
      );
      if (taken.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });
      const binding = await resolveBinding(input, context);
      const validated = await runtime.validateCredentials(binding);
      if (!validated.ok) throw carrierFailure(validated.error);
      const described = await runtime.describe(binding);
      if (!described.ok) throw carrierFailure(described.error);
      const merged = {
        sender_address_source: settings.sender_address_source ?? 'warehouse',
        custom_sender_address: settings.custom_sender_address ?? null,
        default_label_format: settings.default_label_format ?? 'pdf',
        capabilities: described.output.capabilities,
      };
      if (
        input.default_label_format === undefined &&
        !merged.capabilities.label_formats.includes('pdf')
      ) {
        merged.default_label_format =
          (merged.capabilities.label_formats[0] as
            typeof merged.default_label_format | undefined) ?? 'pdf';
      }
      checkMerged(merged);
      let row: AccountRow | undefined;
      try {
        [row] = await db
          .insert(schema.carrierAccount)
          .values({
            ...settings,
            ...merged,
            name: settings.name,
            id: newId(),
            environment_id: environment.id,
            carrier: binding.carrier,
            integration_connection_id: binding.integration_connection_id,
            app_id: binding.app_id,
            mode: binding.mode,
            services: described.output.services,
            health_status: 'ok',
            last_health_check_at: deps.now(),
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
            ...actorColumns(context),
          })
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'name');
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      runtime.breakers.reset(row.id);
      await writeAudit(deps.audit, context, {
        operation: 'carrier_account.create',
        action: 'create',
        resource: { type: 'carrier_account', id: row.id, display: row.name },
        after: row,
      });
      await emit(context, 'carrier_account.created', row.id, accountEventData(row));
      return present(row);
    }) satisfies OperationHandler<typeof carrierAccountCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findAccount(environment.id, input.id, { lock: true });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const settings = settingsOf(input);
      if (
        settings.name !== undefined &&
        settings.name.toLowerCase() !== current.name.toLowerCase()
      ) {
        const taken = await db.execute(
          sql`select 1 from carrier_account where environment_id = ${environment.id}
                and lower(name) = lower(${settings.name}) and id <> ${current.id} limit 1`,
        );
        if (taken.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });
      }
      let services = current.services;
      let capabilities = current.capabilities;
      if (input.refresh === true) {
        const described = await runtime.describe(bindingOf(current));
        if (!described.ok) throw carrierFailure(described.error);
        services = mergeServices(described.output.services, current.services);
        capabilities = described.output.capabilities;
      }
      services = patchServices(services, input.services);
      const next = {
        sender_address_source: settings.sender_address_source ?? current.sender_address_source,
        custom_sender_address:
          settings.custom_sender_address !== undefined
            ? settings.custom_sender_address
            : current.custom_sender_address,
        default_label_format: settings.default_label_format ?? current.default_label_format,
        capabilities,
      };
      if (
        settings.sender_address_source === 'warehouse' &&
        settings.custom_sender_address === undefined
      ) {
        next.custom_sender_address = null;
      }
      checkMerged(next);
      const changes = { ...settings, ...next, services };
      const diff = diffFields(current, changes, ACCOUNT_CHANGE_FIELDS);
      if (Object.keys(diff).length === 0) return present(current);
      const [row] = await db
        .update(schema.carrierAccount)
        .set({ ...changes, version: current.version + 1, ...actorColumns(context) })
        .where(eq(schema.carrierAccount.id, current.id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'carrier_account.update',
        action: 'update',
        resource: { type: 'carrier_account', id: row.id, display: row.name },
        before: current,
        after: row,
      });
      await emit(context, 'carrier_account.updated', row.id, accountEventData(row), diff);
      return present(row);
    }) satisfies OperationHandler<typeof carrierAccountUpdate>,

    test: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findAccount(environment.id, input.id, { lock: true });
      const started = deps.now().getTime();
      const validated = await runtime.validateCredentials(bindingOf(current));
      let services = current.services;
      let error: CarrierError | null = validated.ok ? null : validated.error;
      if (validated.ok) {
        const described = await runtime.describe(bindingOf(current));
        if (described.ok) {
          services = mergeServices(described.output.services, current.services);
        } else error = described.error;
      }
      const latency = Math.max(0, deps.now().getTime() - started);
      const row = await runtime.applyHealth(
        current,
        error === null
          ? { kind: 'validated' }
          : { kind: 'validation_failed', error: error.message },
        context,
        { checked: true },
      );
      if (error === null) runtime.breakers.reset(current.id);
      return {
        ok: error === null,
        latency_ms: latency,
        error: error === null ? null : { code: error.code, message: error.message },
        health_status: row.health_status,
        services,
      };
    }) satisfies OperationHandler<typeof carrierAccountTest>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findAccount(environment.id, input.id, { lock: true });
      const methods = await db.execute<{ id: string; name: string }>(sql`
        select id, name from shipping_method where carrier_account_id = ${current.id}
         order by name limit 50`);
      if (methods.rows.length > 0) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: {
            methods: methods.rows.map((method) => ({
              id: encodePublicId('shm', method.id),
              name: method.name,
            })),
          },
        });
      }
      // F17.10: labels keep their account (a not-null reference); deactivate the account instead.
      const labels = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from shipment_label where carrier_account_id = ${current.id}`);
      const labelCount = Number(labels.rows[0]?.n ?? 0);
      if (labelCount > 0) {
        throw new ApiError({ code: 'DEPENDENCY', details: { labels: labelCount } });
      }
      await db.delete(schema.carrierAccount).where(eq(schema.carrierAccount.id, current.id));
      runtime.breakers.reset(current.id);
      await writeAudit(deps.audit, context, {
        operation: 'carrier_account.delete',
        action: 'delete',
        resource: { type: 'carrier_account', id: current.id, display: current.name },
        before: current,
      });
      await emit(context, 'carrier_account.deleted', current.id, {
        id: accountEventData(current).id,
        name: current.name,
        carrier: current.carrier,
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof carrierAccountDelete>,
  };
}
