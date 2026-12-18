import {
  ApiError,
  decodePublicId,
  encodePublicId,
  isUrlTemplateKey,
  renderUrlTemplate,
  resolveList,
  slugify,
  validateUrlTemplate,
  assertExpectedVersion,
  type Channel,
  type ListSpec,
  type Predicate,
  type Readiness,
  type ChannelCreated,
  type channelActivate,
  type channelCreate,
  type channelDuplicate,
  type channelSettingsDefaults,
  type channelDeactivate,
  type channelDelete,
  type channelDeletePreflight,
  type channelGet,
  type channelList,
  type channelReadiness,
  type channelRenderUrl,
  type channelReorder,
  type channelSetCountries,
  type channelSetDefault,
  type channelSetLocales,
  type channelUpdate,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { isValidTimeZone } from '../store-settings/rules.js';
import {
  channelError,
  invalid,
  uniqueConstraint,
  uniqueError,
  type ChannelErrorCode,
} from './errors.js';
import type { ChannelsDependencies, ReadinessCheck } from './ports.js';
import { MIGRATION_BLOCKERS, type DeleteBlocker } from './providers.js';
import { auditSnapshot, loadMemberships, presentChannel, type ChannelRow } from './present.js';

type Members = { countries: { code: string; name: string }[]; locales: string[] };

const SET_OPS = ['eq', 'neq', 'in', 'nin'] as const;
const LIST_SPEC: ListSpec = {
  filters: {
    status: SET_OPS,
    channel_type: SET_OPS,
    currency_code: SET_OPS,
    country: ['eq', 'in'],
  },
  sortable: ['sort_order', 'name', 'created_at'],
  defaultSort: [{ field: 'sort_order' }, { field: 'name' }],
};
const COLUMNS: SortColumns = {
  id: sql`c.id`,
  sort_order: sql`c.sort_order`,
  name: sql`lower(c.name)`,
  created_at: sql`c.created_at`,
};

const LEGAL_FIELDS = ['legal_name', 'legal_address', 'support_email'] as const;

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function actorOf(context: OperationContext) {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
}

/** `chn_…` id or slug. */
function referenceOf(value: string): ReturnType<typeof sql> {
  const id = decodePublicId('chn', value);
  return id === undefined
    ? sql`${schema.channel.slug} = ${value}`
    : sql`${schema.channel.id} = ${id}`;
}

const FILTER_COLUMNS: Record<string, ReturnType<typeof sql>> = {
  status: sql`c.status`,
  channel_type: sql`c.channel_type`,
  currency_code: sql`c.currency_code`,
};

/** Turns a validated list filter into SQL; only the fields of `LIST_SPEC.filters` and the universal ones reach it. */
export function predicateSql(node: Predicate): ReturnType<typeof sql> {
  if (node.kind === 'and') return sql`(${sql.join(node.items.map(predicateSql), sql` and `)})`;
  if (node.kind === 'or') return sql`(${sql.join(node.items.map(predicateSql), sql` or `)})`;
  if (node.kind === 'not') return sql`(not ${predicateSql(node.item)})`;
  const values = Array.isArray(node.value) ? node.value : [node.value];
  const list = sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
  const negate = node.op === 'neq' || node.op === 'nin';
  if (node.path === 'country') {
    const inner = sql`exists (select 1 from channel_country cc where cc.channel_id = c.id and cc.country_code in (${list}))`;
    return negate ? sql`(not ${inner})` : inner;
  }
  const column = node.path === 'id' ? sql`c.id::text` : FILTER_COLUMNS[node.path];
  if (!column) throw invalid(`filter.${node.path}`, 'field_not_filterable');
  return negate ? sql`${column} not in (${list})` : sql`${column} in (${list})`;
}

export function nameSlug(name: string): string {
  return slugify(name).slice(0, 64).replace(/-+$/, '');
}

/** `pl` → `PL`, `eu-eur` → `EUEUR`; at most 10 characters, letters and digits only. */
export function nameCode(slug: string): string {
  return slug
    .replace(/[^a-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 10);
}

/** BR-F05-22: https origins without a path; `http://localhost:*` outside production. */
export function originProblem(origin: string, production: boolean): boolean {
  if (/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(origin)) return false;
  return !production && /^http:\/\/localhost(:\d{1,5}|:\*)?$/.test(origin) ? false : true;
}

export function baseUrlProblem(url: string, production: boolean): boolean {
  if (url.length > 2048 || url.endsWith('/')) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (parsed.protocol === 'https:') return false;
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  return !(parsed.protocol === 'http:' && (!production || local));
}

export function channelsHandlers(deps: ChannelsDependencies) {
  async function storeRow(): Promise<typeof schema.storeSettings.$inferSelect> {
    const rows = await db.select().from(schema.storeSettings).limit(1);
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND', details: { resource: 'store_settings' } });
    return row;
  }

  async function load(
    value: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<ChannelRow> {
    const query = db.select().from(schema.channel).where(referenceOf(value)).limit(1);
    const rows = await (options.lock ? query.for('update') : query);
    const row = rows[0];
    if (!row) throw channelError('CHANNEL_NOT_FOUND', options.field ?? 'id');
    return row;
  }

  async function membersOf(channelId: string): Promise<Members> {
    const loaded = await loadMemberships([channelId]);
    return {
      countries: loaded.countries.get(channelId) ?? [],
      locales: loaded.locales.get(channelId) ?? [],
    };
  }

  async function view(row: ChannelRow, members?: Members): Promise<Channel> {
    const resolved = members ?? (await membersOf(row.id));
    const store = await storeRow();
    const usage = await deps.usage.counts(row.id);
    const presented = presentChannel(row, resolved, store.default_url_templates, usage.orders > 0);
    return { ...presented, settings: await deps.providers.references(row.id) };
  }

  async function activeCountries(codes: readonly string[]): Promise<void> {
    const unique = new Set(codes);
    if (unique.size !== codes.length) throw invalid('countries', 'duplicate', 'UNIQUE');
    const found = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.is_active} and ${inArray(schema.country.code, [...codes])}`);
    const known = new Set(found.map((row) => row.code));
    const missing = codes.filter((code) => !known.has(code));
    if (missing.length > 0)
      throw channelError('COUNTRY_INACTIVE', 'countries', { countries: missing });
  }

  async function enabledLocales(locales: readonly string[], field = 'locales'): Promise<string[]> {
    const canonical = locales.map((locale) => canonicalLocale(locale, field));
    if (new Set(canonical).size !== canonical.length) throw invalid(field, 'duplicate', 'UNIQUE');
    const found = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(
        sql`${schema.environmentLocale.is_active} and ${inArray(schema.environmentLocale.locale, canonical)}`,
      );
    const known = new Set(found.map((row) => row.locale));
    const missing = canonical.filter((locale) => !known.has(locale));
    if (missing.length > 0) throw channelError('LOCALE_NOT_ENABLED', field, { locales: missing });
    return canonical;
  }

  async function environmentDefaultLocale(): Promise<string> {
    const rows = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.is_default}`)
      .limit(1);
    const locale = rows[0]?.locale;
    if (!locale)
      throw channelError('LOCALE_NOT_ENABLED', 'locales', { reason: 'no_default_locale' });
    return locale;
  }

  function checkTemplates(
    templates: Record<string, string | null | undefined>,
    production: boolean,
  ): void {
    for (const [key, template] of Object.entries(templates)) {
      if (template === null || template === undefined) continue;
      if (!isUrlTemplateKey(key)) throw invalid(`url_templates.${key}`, 'unknown_key');
      const problem = validateUrlTemplate(key, template, { production });
      if (!problem) continue;
      const details =
        problem.code === 'URL_TEMPLATE_UNKNOWN_PLACEHOLDER'
          ? { placeholder: problem.placeholder }
          : { reason: problem.reason };
      throw channelError(problem.code, `url_templates.${key}`, details);
    }
  }

  function checkStorefront(
    input: {
      storefront_base_url?: string | null | undefined;
      allowed_origins?: string[] | undefined;
      timezone?: string | null | undefined;
    },
    production: boolean,
  ): void {
    if (input.storefront_base_url && baseUrlProblem(input.storefront_base_url, production)) {
      throw invalid('storefront_base_url', 'invalid_url', 'INVALID_FORMAT');
    }
    input.allowed_origins?.forEach((origin, index) => {
      if (originProblem(origin, production)) {
        throw invalid(`allowed_origins.${String(index)}`, 'invalid_origin', 'INVALID_FORMAT');
      }
    });
    if (input.timezone && !isValidTimeZone(input.timezone)) {
      throw invalid('timezone', 'unknown_time_zone');
    }
  }

  async function write(
    context: OperationContext,
    row: ChannelRow,
    changes: Partial<ChannelRow>,
  ): Promise<ChannelRow> {
    const actor = context.principal.actor;
    try {
      const [updated] = await db
        .update(schema.channel)
        .set({
          ...changes,
          version: sql`${schema.channel.version} + 1`,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.channel.id} = ${row.id}`)
        .returning();
      if (!updated) throw channelError('CHANNEL_NOT_FOUND', 'id');
      return updated;
    } catch (error) {
      const constraint = uniqueConstraint(error);
      if (constraint !== null) throw uniqueError(constraint);
      throw error;
    }
  }

  async function announce(
    context: OperationContext,
    type: 'channel.created' | 'channel.updated',
    after: Channel,
    changes?: Record<string, [unknown, unknown]>,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: decodePublicId('chn', after.id) as string },
      data: after,
      ...(changes === undefined ? {} : { changes }),
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'execute',
    before: { row: ChannelRow; members: Members } | null,
    after: { row: ChannelRow; members: Members },
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: {
        type: 'channel',
        id: after.row.id,
        display: after.row.name,
        channelId: after.row.id,
      },
      actor: context.principal.actor,
      before: before ? auditSnapshot(before.row, before.members) : null,
      after: auditSnapshot(after.row, after.members),
      context: extra,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      via: context.via,
    });
  }

  /** Reports the blocking checks of BR-F05-17; contributors of other modules add theirs. */
  async function readinessOf(row: ChannelRow, environmentKind: string): Promise<Readiness> {
    const checks: ReadinessCheck[] = [];
    const store = await storeRow();
    const missing: string[] = [];
    if (environmentKind === 'production') {
      for (const field of LEGAL_FIELDS) {
        const value = store[field];
        if (value === null || value === '') missing.push(field);
      }
    }
    checks.push({
      key: 'store_settings.legal',
      level: missing.length === 0 ? 'ok' : 'blocking',
      message:
        missing.length === 0
          ? 'The store settings are complete.'
          : `The store settings lack: ${missing.join(', ')}.`,
      fix_link: '/settings/legal',
    });
    const countryRows = await db
      .select({ code: schema.channelCountry.country_code })
      .from(schema.channelCountry)
      .where(sql`${schema.channelCountry.channel_id} = ${row.id}`);
    checks.push({
      key: 'countries',
      level: countryRows.length > 0 ? 'ok' : 'blocking',
      message:
        countryRows.length > 0
          ? 'The channel sells to at least one country.'
          : 'The channel has no country.',
      fix_link: `/settings/channels/${encodePublicId('chn', row.id)}`,
    });
    const currency = await db
      .select({ is_active: schema.currency.is_active })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${row.currency_code}`)
      .limit(1);
    const currencyActive = currency[0]?.is_active === true;
    checks.push({
      key: 'currency',
      level: currencyActive ? 'ok' : 'blocking',
      message: currencyActive ? 'The currency is active.' : 'The currency is no longer active.',
      fix_link: `/settings/channels/${encodePublicId('chn', row.id)}`,
    });
    const locale = await db
      .select({ is_active: schema.environmentLocale.is_active })
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.locale} = ${row.default_locale}`)
      .limit(1);
    checks.push({
      key: 'default_locale',
      level: locale[0]?.is_active === true ? 'ok' : 'blocking',
      message:
        locale[0]?.is_active === true
          ? 'The default locale is active.'
          : 'The default locale of the channel is not active.',
      fix_link: `/settings/channels/${encodePublicId('chn', row.id)}`,
    });
    for (const contributor of deps.readiness) checks.push(...(await contributor.check(row)));
    return { ready: checks.every((check) => check.level !== 'blocking'), checks };
  }

  async function missingLegal(): Promise<string[]> {
    const store = await storeRow();
    return LEGAL_FIELDS.filter((field) => store[field] === null || store[field] === '');
  }

  const get: OperationHandler<typeof channelGet> = async (input) => view(await load(input.id));

  const list: OperationHandler<typeof channelList> = async (input, context) => {
    const resolved = resolveList(input, LIST_SPEC);
    const cursorQuery = {
      op: 'channel.list',
      filter: undefined,
      search: resolved.search,
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const conditions = [sql`true`];
    if (resolved.filter) conditions.push(predicateSql(resolved.filter));
    if (resolved.search) {
      const pattern = `%${resolved.search.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(
        sql`(c.name ilike ${pattern} or c.slug ilike ${pattern} or c.code ilike ${pattern})`,
      );
    }
    if (after) conditions.push(keysetWhere(resolved.sort, after, COLUMNS));
    const found = await db.execute<{
      id: string;
      sort_order: number;
      name: string;
      created_at: Date;
    }>(sql`
      select c.id, c.sort_order, lower(c.name) as name, c.created_at
        from channel c
       where ${sql.join(conditions, sql` and `)}
       order by ${orderBy(resolved.sort, COLUMNS)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((item) => item.id);
    const rows =
      ids.length === 0
        ? []
        : await db.select().from(schema.channel).where(inArray(schema.channel.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const members = await loadMemberships(ids);
    const store = await storeRow();
    const items: Channel[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) continue;
      const usage = await deps.usage.counts(id);
      items.push(
        presentChannel(
          row,
          { countries: members.countries.get(id) ?? [], locales: members.locales.get(id) ?? [] },
          store.default_url_templates,
          usage.orders > 0,
        ),
      );
    }
    return { items, page_info: page.page_info };
  };

  type CreateInput = Parameters<OperationHandler<typeof channelCreate>>[0];

  /** §8.2; with `source` the providers clone its settings instead of creating them (duplicate). */
  async function createChannel(
    input: CreateInput,
    context: OperationContext,
    source?: ChannelRow,
  ): Promise<{ row: ChannelRow; result: Channel }> {
    const environment = environmentOf(context);
    const production = environment.kind === 'production';
    const store = await storeRow();

    const max = await deps.limits.maxChannels();
    if (max !== null) {
      const counted = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from channel where status <> 'deleting'`,
      );
      if ((counted.rows[0]?.n ?? 0) >= max) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: 'channels.max', max },
        });
      }
    }

    const currency = await db
      .select({ is_active: schema.currency.is_active })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${input.currency_code}`)
      .limit(1);
    if (!currency[0]?.is_active) {
      throw channelError('CHANNEL_CURRENCY_INACTIVE', 'currency_code');
    }

    await activeCountries(input.countries);
    const defaultCountry =
      input.default_country ??
      (input.countries.includes(store.default_country)
        ? store.default_country
        : input.countries[0]);
    if (defaultCountry === undefined || !input.countries.includes(defaultCountry)) {
      throw channelError('CHANNEL_DEFAULT_COUNTRY_REQUIRED', 'default_country');
    }

    const envDefault = await environmentDefaultLocale();
    const locales = await enabledLocales(input.locales ?? [envDefault]);
    const defaultLocale = input.default_locale
      ? canonicalLocale(input.default_locale, 'default_locale')
      : locales.includes(envDefault)
        ? envDefault
        : (locales[0] as string);
    if (!locales.includes(defaultLocale)) {
      throw channelError('CHANNEL_DEFAULT_LOCALE_REQUIRED', 'default_locale');
    }

    checkStorefront(input, production);
    checkTemplates(input.url_templates ?? {}, production);

    const overrides = input.settings_overrides ?? {};
    for (const table of deps.providers.unknownTables(overrides)) {
      throw invalid(`settings_overrides.${table}`, 'provider_not_registered');
    }
    const assignments: [string, readonly string[] | undefined, string][] = [
      ['warehouse_ids', input.warehouse_ids, 'warehouses'],
      ['shipping_zone_ids', input.shipping_zone_ids, 'shippingZones'],
      ['payment_method_ids', input.payment_method_ids, 'paymentMethods'],
    ];
    for (const [field, ids, port] of assignments) {
      if (ids && ids.length > 0 && !deps.assignments[port as keyof typeof deps.assignments]) {
        throw invalid(field, 'module_not_available');
      }
    }

    const slug =
      input.slug ?? (await freeValue(nameSlug(input.name) || 'channel', 'slug', (v) => v));
    const code =
      input.code ??
      (await freeValue(
        nameCode(slug) || 'CH',
        'code',
        (v, n) => `${v.slice(0, 10 - String(n).length)}${String(n)}`,
      ));

    const existing = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from channel where is_default`,
    );
    const isDefault = (existing.rows[0]?.n ?? 0) === 0;

    const actor = context.principal.actor;
    let row: ChannelRow;
    try {
      const inserted = await db
        .insert(schema.channel)
        .values({
          environment_id: environment.id,
          name: input.name,
          slug,
          code,
          channel_type: input.channel_type ?? 'online_store',
          description: input.description ?? null,
          currency_code: input.currency_code,
          default_country: defaultCountry,
          default_locale: defaultLocale,
          status: 'inactive',
          is_default: isDefault,
          timezone: input.timezone ?? null,
          storefront_base_url: input.storefront_base_url ?? null,
          url_templates: (input.url_templates ?? {}) as Record<string, string>,
          allowed_origins: input.allowed_origins ?? [],
          color: input.color ?? null,
          sort_order: input.sort_order ?? 0,
          external_reference: input.external_reference ?? null,
          metadata: input.metadata ?? {},
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
      row = inserted[0] as ChannelRow;
    } catch (error) {
      const constraint = uniqueConstraint(error);
      if (constraint !== null) throw uniqueError(constraint);
      throw error;
    }
    await db.insert(schema.channelCountry).values(
      input.countries.map((country_code, sort_order) => ({
        environment_id: environment.id,
        channel_id: row.id,
        country_code,
        sort_order,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    );
    await db.insert(schema.channelLocale).values(
      locales.map((locale, sort_order) => ({
        environment_id: environment.id,
        channel_id: row.id,
        locale,
        sort_order,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    );

    if (source) {
      await deps.providers.clone(source, row);
    } else {
      await deps.providers.create(
        row,
        {
          channelType: row.channel_type,
          defaultCountry: row.default_country,
          currencyCode: row.currency_code,
          storeSettings: store,
        },
        overrides,
      );
      await deps.assignments.warehouses?.(row, input.warehouse_ids ?? []);
      await deps.assignments.shippingZones?.(row, input.shipping_zone_ids ?? []);
      await deps.assignments.paymentMethods?.(row, input.payment_method_ids ?? []);
    }

    const members = await membersOf(row.id);
    const result = await view(row, members);
    await announce(context, 'channel.created', result);
    for (const locale of locales)
      await announceLocale(context, 'channel.locale_added', row.id, locale);
    await audit(
      context,
      source ? 'channel.duplicate' : 'channel.create',
      'create',
      null,
      { row, members },
      source ? { source_channel_id: source.id } : {},
    );
    return { row, result };
  }

  const create: OperationHandler<typeof channelCreate> = async (input, context) => {
    const { row, result } = await createChannel(input, context);
    if (!input.activate) return { ...result, bulk_operation_id: null, activation: null };
    return { ...(await tryActivate(row, context, result)), bulk_operation_id: null };
  };

  /** `activate` after create: a refused activation leaves the created, inactive channel (§8.2). */
  async function tryActivate(
    row: ChannelRow,
    context: OperationContext,
    created: Channel,
  ): Promise<Omit<ChannelCreated, 'bulk_operation_id'>> {
    try {
      const activated: Channel & { readiness?: unknown } = await activateRow(row, context);
      delete activated.readiness;
      return { ...activated, activation: { activated: true, error: null } };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const first = error.items[0];
      return {
        ...created,
        activation: {
          activated: false,
          error: { code: first?.code ?? 'INVALID', message: error.message },
        },
      };
    }
  }

  const duplicate: OperationHandler<typeof channelDuplicate> = async (input, context) => {
    const source = await load(input.id);
    if (input.currency_code !== undefined && input.currency_code !== source.currency_code) {
      // A different currency needs the listing price strategy of F05.5.
      throw invalid('currency_code', 'price_strategy_required');
    }
    const members = await membersOf(source.id);
    const { row, result } = await createChannel(
      {
        name: input.name,
        ...(input.slug === undefined ? {} : { slug: input.slug }),
        ...(input.code === undefined ? {} : { code: input.code }),
        channel_type: source.channel_type,
        description: source.description,
        currency_code: source.currency_code,
        countries: members.countries.map((country) => country.code),
        default_country: source.default_country,
        locales: members.locales,
        default_locale: source.default_locale,
        timezone: source.timezone,
        url_templates: source.url_templates,
        color: source.color,
        metadata: source.metadata,
      },
      context,
      source,
    );
    const bulk = input.copy_listings ? await deps.copier.copy(source, row, {}) : null;
    return { ...result, bulk_operation_id: bulk, activation: null };
  };

  const settingsDefaults: OperationHandler<typeof channelSettingsDefaults> = async (input) => {
    const store = await storeRow();
    const providers = await deps.providers.defaults({
      channelType: input.channel_type ?? 'online_store',
      defaultCountry: input.default_country ?? store.default_country,
      currencyCode: input.currency_code ?? '',
      storeSettings: store,
    });
    return {
      providers,
      assignments: {
        warehouses: deps.assignments.warehouses !== undefined,
        shipping_zones: deps.assignments.shippingZones !== undefined,
        payment_methods: deps.assignments.paymentMethods !== undefined,
      },
    };
  };

  /** The first free `value`, then `value-2`, … (or the code variant `PL2`). */
  async function freeValue(
    base: string,
    column: 'slug' | 'code',
    withSuffix: (value: string, n: number) => string,
  ): Promise<string> {
    const taken = await db.execute<{ v: string }>(
      column === 'slug'
        ? sql`select slug as v from channel where slug = ${base} or slug like ${`${base}-%`}`
        : sql`select code as v from channel where code ~ ${`^${base.replace(/[^A-Z0-9]/g, '')}[0-9]*$`}`,
    );
    const used = new Set(taken.rows.map((row) => row.v));
    if (!used.has(base)) return base;
    for (let n = 2; n < 1000; n += 1) {
      const candidate =
        column === 'slug' ? `${base.slice(0, 60)}-${String(n)}` : withSuffix(base, n);
      if (!used.has(candidate)) return candidate;
    }
    throw new ApiError({ code: 'UNIQUE', field: column });
  }

  async function announceLocale(
    context: OperationContext,
    type: 'channel.locale_added' | 'channel.locale_removed',
    channelId: string,
    locale: string,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: channelId },
      data: { channel_id: encodePublicId('chn', channelId), locale },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  function delta(
    before: ChannelRow,
    after: ChannelRow,
    keys: readonly (keyof ChannelRow)[],
  ): Record<string, [unknown, unknown]> {
    const out: Record<string, [unknown, unknown]> = {};
    for (const key of keys) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
        out[key] = [before[key] ?? null, after[key] ?? null];
      }
    }
    return out;
  }

  const FIELD_KEYS = [
    'name',
    'slug',
    'code',
    'channel_type',
    'description',
    'currency_code',
    'default_country',
    'default_locale',
    'timezone',
    'storefront_base_url',
    'url_templates',
    'allowed_origins',
    'color',
    'sort_order',
    'external_reference',
    'metadata',
  ] as const satisfies readonly (keyof ChannelRow)[];

  const update: OperationHandler<typeof channelUpdate> = async (input, context) => {
    const environment = environmentOf(context);
    const production = environment.kind === 'production';
    const current = await load(input.id, { lock: true });
    if (current.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    assertExpectedVersion(current.version, input.expected_version);
    const before = await membersOf(current.id);
    const next: Partial<ChannelRow> = {};
    const usage = await deps.usage.counts(current.id);
    const hasOrders = usage.orders > 0;

    if (input.name !== undefined) next.name = input.name;
    if (input.channel_type !== undefined) next.channel_type = input.channel_type;
    if (input.description !== undefined) next.description = input.description;
    if (input.color !== undefined) next.color = input.color;
    if (input.sort_order !== undefined) next.sort_order = input.sort_order;
    if (input.external_reference !== undefined) next.external_reference = input.external_reference;
    if (input.metadata !== undefined) next.metadata = input.metadata;
    if (input.timezone !== undefined) next.timezone = input.timezone;
    if (input.allowed_origins !== undefined) next.allowed_origins = input.allowed_origins;
    if (input.storefront_base_url !== undefined)
      next.storefront_base_url = input.storefront_base_url;
    checkStorefront(input, production);

    // BR-F05-10: the slug locks at the first activation (or the first order).
    if (input.slug !== undefined && input.slug !== current.slug) {
      if (current.first_activated_at !== null || hasOrders) {
        throw channelError('CHANNEL_SLUG_IMMUTABLE', 'slug');
      }
      next.slug = input.slug;
    }
    if (input.code !== undefined && input.code !== current.code) {
      const store = await storeRow();
      const inFormats = Object.values(store.number_formats).some((spec) =>
        spec.format.includes('{channel_code}'),
      );
      if (inFormats && (current.first_activated_at !== null || hasOrders)) {
        throw channelError('CHANNEL_CODE_IMMUTABLE', 'code');
      }
      next.code = input.code;
    }

    // BR-F05-11. Listing prices follow with F05.5 (`listing_price_strategy`, provider hooks).
    if (input.currency_code !== undefined && input.currency_code !== current.currency_code) {
      const blockers = {
        orders: usage.orders,
        checkouts: usage.checkouts,
        payment_transactions: usage.payment_transactions,
        price_lists: usage.price_lists,
      };
      if (Object.values(blockers).some((count) => count > 0)) {
        throw channelError('CHANNEL_CURRENCY_LOCKED', 'currency_code', blockers);
      }
      const currency = await db
        .select({ is_active: schema.currency.is_active })
        .from(schema.currency)
        .where(sql`${schema.currency.code} = ${input.currency_code}`)
        .limit(1);
      if (!currency[0]?.is_active) throw channelError('CHANNEL_CURRENCY_INACTIVE', 'currency_code');
      next.currency_code = input.currency_code;
    }

    if (input.default_country !== undefined) {
      if (!before.countries.some((country) => country.code === input.default_country)) {
        throw channelError('CHANNEL_DEFAULT_COUNTRY_REQUIRED', 'default_country');
      }
      next.default_country = input.default_country;
    }
    if (input.default_locale !== undefined) {
      const locale = canonicalLocale(input.default_locale, 'default_locale');
      if (!before.locales.includes(locale)) {
        throw channelError('CHANNEL_DEFAULT_LOCALE_REQUIRED', 'default_locale');
      }
      next.default_locale = locale;
    }
    if (input.url_templates !== undefined) {
      checkTemplates(input.url_templates, production);
      const merged = Object.fromEntries(
        Object.entries({ ...current.url_templates, ...input.url_templates }).filter(
          ([key, template]) =>
            input.url_templates?.[key as keyof typeof input.url_templates] !== null &&
            template !== null,
        ),
      ) as Record<string, string>;
      next.url_templates = merged;
    }

    const changed: Partial<ChannelRow> = {};
    for (const key of Object.keys(next) as (keyof ChannelRow)[]) {
      if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
        Object.assign(changed, { [key]: next[key] });
      }
    }
    if (Object.keys(changed).length === 0) return view(current, before);

    const row = await write(context, current, changed);
    const result = await view(row, before);
    await announce(context, 'channel.updated', result, delta(current, row, FIELD_KEYS));
    await audit(
      context,
      'channel.update',
      'update',
      { row: current, members: before },
      { row, members: before },
    );
    return result;
  };

  const setCountries: OperationHandler<typeof channelSetCountries> = async (input, context) => {
    const environment = environmentOf(context);
    const current = await load(input.id, { lock: true });
    if (current.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    await activeCountries(input.countries);
    if (!input.countries.includes(current.default_country)) {
      throw channelError('CHANNEL_DEFAULT_COUNTRY_REQUIRED', 'countries', {
        default_country: current.default_country,
      });
    }
    const before = await membersOf(current.id);
    const actor = context.principal.actor;
    await db
      .delete(schema.channelCountry)
      .where(sql`${schema.channelCountry.channel_id} = ${current.id}`);
    await db.insert(schema.channelCountry).values(
      input.countries.map((country_code, sort_order) => ({
        environment_id: environment.id,
        channel_id: current.id,
        country_code,
        sort_order,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    );
    const row = await write(context, current, {});
    const members = await membersOf(row.id);
    const result = await view(row, members);
    await announce(context, 'channel.updated', result, {
      countries: [before.countries.map((c) => c.code), members.countries.map((c) => c.code)],
    });
    await audit(
      context,
      'channel.set_countries',
      'update',
      { row: current, members: before },
      { row, members },
    );
    return result;
  };

  const setLocales: OperationHandler<typeof channelSetLocales> = async (input, context) => {
    const environment = environmentOf(context);
    const current = await load(input.id, { lock: true });
    if (current.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    const locales = await enabledLocales(input.locales);
    const defaultLocale = canonicalLocale(input.default_locale, 'default_locale');
    if (!locales.includes(defaultLocale)) {
      throw channelError('CHANNEL_DEFAULT_LOCALE_REQUIRED', 'default_locale');
    }
    const before = await membersOf(current.id);
    const actor = context.principal.actor;
    await db
      .delete(schema.channelLocale)
      .where(sql`${schema.channelLocale.channel_id} = ${current.id}`);
    await db.insert(schema.channelLocale).values(
      locales.map((locale, sort_order) => ({
        environment_id: environment.id,
        channel_id: current.id,
        locale,
        sort_order,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    );
    const row = await write(context, current, { default_locale: defaultLocale });
    const members = await membersOf(row.id);
    const result = await view(row, members);
    await announce(context, 'channel.updated', result, {
      locales: [before.locales, members.locales],
      ...delta(current, row, ['default_locale']),
    });
    for (const locale of locales.filter((l) => !before.locales.includes(l))) {
      await announceLocale(context, 'channel.locale_added', row.id, locale);
    }
    for (const locale of before.locales.filter((l) => !locales.includes(l))) {
      await announceLocale(context, 'channel.locale_removed', row.id, locale);
    }
    await audit(
      context,
      'channel.set_locales',
      'update',
      { row: current, members: before },
      { row, members },
    );
    return result;
  };

  const activate: OperationHandler<typeof channelActivate> = async (input, context) =>
    activateRow(await load(input.id, { lock: true }), context);

  async function activateRow(current: ChannelRow, context: OperationContext) {
    const environment = environmentOf(context);
    if (current.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    const members = await membersOf(current.id);
    if (current.status === 'active') {
      return {
        ...(await view(current, members)),
        readiness: await readinessOf(current, environment.kind),
      };
    }
    if (environment.kind === 'production') {
      const missing = await missingLegal();
      if (missing.length > 0) throw channelError('SETTINGS_INCOMPLETE', undefined, { missing });
    }
    const readiness = await readinessOf(current, environment.kind);
    if (!readiness.ready) {
      throw channelError('CHANNEL_NOT_READY', undefined, {
        checks: readiness.checks.filter((check) => check.level === 'blocking'),
      });
    }
    const now = new Date();
    const row = await write(context, current, {
      status: 'active',
      status_reason: null,
      activated_at: now,
      first_activated_at: current.first_activated_at ?? now,
    });
    const result = await view(row, members);
    await emitEvent({
      type: 'channel.status_changed',
      subject: { id: row.id },
      data: { ...result, from: 'inactive', to: 'active', reason: null },
      changes: { status: ['inactive', 'active'] },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
    await audit(
      context,
      'channel.activate',
      'execute',
      { row: current, members },
      { row, members },
    );
    return { ...result, readiness };
  }

  const deactivate: OperationHandler<typeof channelDeactivate> = async (input, context) => {
    const current = await load(input.id, { lock: true });
    if (current.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    const members = await membersOf(current.id);
    if (current.status === 'inactive') return view(current, members);
    const row = await write(context, current, {
      status: 'inactive',
      status_reason: input.reason ?? null,
      deactivated_at: new Date(),
    });
    const result = await view(row, members);
    await emitEvent({
      type: 'channel.status_changed',
      subject: { id: row.id },
      data: { ...result, from: 'active', to: 'inactive', reason: input.reason ?? null },
      changes: { status: ['active', 'inactive'] },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
    await audit(
      context,
      'channel.deactivate',
      'execute',
      { row: current, members },
      { row, members },
      input.reason === undefined ? {} : { reason: input.reason },
    );
    return result;
  };

  const readiness: OperationHandler<typeof channelReadiness> = async (input, context) =>
    readinessOf(await load(input.id), environmentOf(context).kind);

  const setDefault: OperationHandler<typeof channelSetDefault> = async (input, context) => {
    const target = await load(input.id, { lock: true });
    if (target.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    const members = await membersOf(target.id);
    if (target.is_default) return view(target, members);
    // BR-F05-14: the default must be active once any channel is active.
    if (target.status !== 'active') {
      const active = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from channel where status = 'active'`,
      );
      if ((active.rows[0]?.n ?? 0) > 0) throw channelError('CHANNEL_INACTIVE', 'id');
    }
    const previous = (
      await db
        .select()
        .from(schema.channel)
        .where(sql`${schema.channel.is_default}`)
        .for('update')
    )[0];
    if (previous) await write(context, previous, { is_default: false });
    const row = await write(context, target, { is_default: true });
    const result = await view(row, members);
    await announce(context, 'channel.updated', result, { is_default: [false, true] });
    if (previous) {
      const old = await db
        .select()
        .from(schema.channel)
        .where(sql`${schema.channel.id} = ${previous.id}`);
      if (old[0]) {
        await announce(context, 'channel.updated', await view(old[0]), {
          is_default: [true, false],
        });
      }
    }
    await audit(
      context,
      'channel.set_default',
      'update',
      { row: target, members },
      { row, members },
    );
    return result;
  };

  const reorder: OperationHandler<typeof channelReorder> = async (input, context) => {
    const rows: ChannelRow[] = [];
    for (const [index, id] of input.ids.entries()) {
      const current = await load(id, { lock: true, field: `ids.${String(index)}` });
      if (rows.some((row) => row.id === current.id)) {
        throw invalid(`ids.${String(index)}`, 'duplicate', 'UNIQUE');
      }
      rows.push(current);
    }
    const items: Channel[] = [];
    for (const [position, current] of rows.entries()) {
      if (current.sort_order === position) {
        items.push(await view(current));
        continue;
      }
      const members = await membersOf(current.id);
      const row = await write(context, current, { sort_order: position });
      const result = await view(row, members);
      await announce(context, 'channel.updated', result, {
        sort_order: [current.sort_order, position],
      });
      await audit(
        context,
        'channel.reorder',
        'update',
        { row: current, members },
        { row, members },
      );
      items.push(result);
    }
    return { items };
  };

  const renderUrl: OperationHandler<typeof channelRenderUrl> = async (input, context) => {
    const environment = environmentOf(context);
    const row = await load(input.id);
    const store = await storeRow();
    const key = input.template_key;
    const own = row.url_templates[key];
    const fallback = store.default_url_templates[key];
    const template = own ?? (typeof fallback === 'string' ? fallback : undefined);
    if (template === undefined) throw channelError('URL_TEMPLATE_MISSING', 'template_key', { key });
    const rendered = renderUrlTemplate(
      key,
      template,
      {
        baseUrl: row.storefront_base_url ?? store.storefront_url,
        channelSlug: row.slug,
        locale: input.locale ?? row.default_locale,
        values: input.values,
      },
      { production: environment.kind === 'production' },
    );
    if (rendered.ok) return { url: rendered.url };
    const { problem } = rendered;
    if (problem.code === 'URL_TEMPLATE_VALUE_MISSING') {
      throw channelError('URL_TEMPLATE_VALUE_MISSING', `values.${problem.name}`);
    }
    const code: ChannelErrorCode = problem.code;
    throw channelError(code, 'template_key', 'reason' in problem ? { reason: problem.reason } : {});
  };

  /** Σ provider.delete_blockers (§8.4). */
  async function blockersOf(row: ChannelRow): Promise<DeleteBlocker[]> {
    const out: DeleteBlocker[] = [];
    for (const provider of deps.providers.list()) {
      out.push(...((await provider.deleteBlockers?.(row)) ?? []));
    }
    return out;
  }

  const deletePreflight: OperationHandler<typeof channelDeletePreflight> = async (input) => {
    const row = await load(input.id);
    const blockers = await blockersOf(row);
    const targets = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(
        sql`${schema.channel.currency_code} = ${row.currency_code} and ${schema.channel.id} <> ${row.id} and ${schema.channel.status} <> 'deleting'`,
      )
      .orderBy(schema.channel.sort_order, schema.channel.id);
    return {
      blockers,
      requires_migration: blockers.some((item) => MIGRATION_BLOCKERS.includes(item.code)),
      eligible_targets: targets.map((target) => encodePublicId('chn', target.id)),
    };
  };

  /**
   * F05.6 `channel.delete` (§8.4). The migration runs in the request's transaction (one batch of
   * 500 rows at a time per provider), so a failure leaves the channel as it was; there is no
   * bulk operation yet (`bulk_operation_id: null`).
   */
  const remove: OperationHandler<typeof channelDelete> = async (input, context) => {
    const row = await load(input.id, { lock: true });
    if (row.status === 'deleting') throw channelError('CHANNEL_BEING_DELETED');
    if (row.is_default) throw channelError('CHANNEL_IS_DEFAULT', 'id');
    if (environmentOf(context).kind === 'production' && input.confirm_slug !== row.slug) {
      throw new ApiError({ code: 'CONFIRMATION_REQUIRED', field: 'confirm_slug' });
    }
    if (row.status === 'active' && !input.force_deactivate) {
      throw channelError('CHANNEL_ACTIVE', 'force_deactivate');
    }
    const blockers = await blockersOf(row);
    const needed = blockers.filter((item) => MIGRATION_BLOCKERS.includes(item.code));
    let target: ChannelRow | null = null;
    if (input.migrate_to_channel_id !== undefined) {
      target = await load(input.migrate_to_channel_id, {
        lock: true,
        field: 'migrate_to_channel_id',
      });
      if (target.id === row.id || target.status === 'deleting') {
        throw invalid('migrate_to_channel_id', 'invalid_target');
      }
      if (target.currency_code !== row.currency_code) {
        throw channelError('CHANNEL_MIGRATION_CURRENCY_MISMATCH', 'migrate_to_channel_id', {
          currency_code: row.currency_code,
          target_currency_code: target.currency_code,
        });
      }
    } else if (needed.length > 0) {
      throw channelError('CHANNEL_HAS_ORDERS', 'migrate_to_channel_id', { blockers: needed });
    }

    const members = await membersOf(row.id);
    const before = await view(row, members);
    const deleting = await write(context, row, { status: 'deleting' });
    const event = {
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    };
    await emitEvent({
      type: 'channel.status_changed',
      subject: { id: row.id },
      data: { ...before, status: 'deleting', from: row.status, to: 'deleting', reason: null },
      changes: { status: [row.status, 'deleting'] },
      ...event,
    });

    const counts = { orders: 0, checkouts: 0, transactions: 0 };
    const counter: Record<string, keyof typeof counts> = {
      F18: 'orders',
      F15: 'checkouts',
      F16: 'transactions',
    };
    if (target) {
      for (const provider of deps.providers.list()) {
        if (!provider.migrate) continue;
        for (;;) {
          const moved = await provider.migrate(deleting, target, 500);
          const key = counter[provider.module];
          if (key) counts[key] += moved;
          if (moved === 0) break;
        }
      }
    }
    for (const provider of [...deps.providers.list()].reverse()) {
      await provider.delete?.(deleting);
    }
    await db
      .delete(schema.channelCountry)
      .where(sql`${schema.channelCountry.channel_id} = ${row.id}`);
    await db
      .delete(schema.channelLocale)
      .where(sql`${schema.channelLocale.channel_id} = ${row.id}`);
    await db.delete(schema.channel).where(sql`${schema.channel.id} = ${row.id}`);

    const id = encodePublicId('chn', row.id);
    const migratedTo = target ? encodePublicId('chn', target.id) : null;
    await emitEvent({
      type: 'channel.deleted',
      subject: { id: row.id },
      data: { id, slug: row.slug, migrated_to_channel_id: migratedTo, migrated_counts: counts },
      ...event,
    });
    const environment = environmentOf(context);
    await deps.audit.write({
      operation: 'channel.delete',
      action: 'delete',
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'channel', id: row.id, display: row.name, channelId: row.id },
      actor: context.principal.actor,
      before: auditSnapshot(row, members),
      after: null,
      context: { migrated_to_channel_id: migratedTo, migrated_counts: counts },
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      via: context.via,
    });
    return {
      id,
      bulk_operation_id: null,
      status: 'completed' as const,
      migrated_to_channel_id: migratedTo,
      migrated_counts: counts,
    };
  };

  return {
    deletePreflight,
    remove,
    get,
    list,
    create,
    duplicate,
    settingsDefaults,
    update,
    setCountries,
    setLocales,
    activate,
    deactivate,
    readiness,
    setDefault,
    reorder,
    renderUrl,
  };
}

/** BCP-47 canonical form (`pl-pl` → `pl-PL`). */
export function canonicalLocale(tag: string, field: string): string {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical !== undefined) return canonical;
  } catch {
    // fall through
  }
  throw invalid(field, 'invalid_locale', 'INVALID_FORMAT');
}
