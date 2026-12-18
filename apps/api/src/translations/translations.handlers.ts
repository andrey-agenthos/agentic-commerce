import {
  ApiError,
  canonicalLocaleTag,
  decodePublicId,
  encodePublicId,
  type EntityTranslation,
  type translationBulkUpsert,
  type translationCoverage,
  type translationDelete,
  type translationGet,
  type translationList,
  type translationMarkUpToDate,
  type translationPublish,
  type translationUnpublish,
  type translationUpsert,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { loadLocaleRefs } from '../locales/chain.js';
import type { TranslationsDependencies } from './ports.js';
import {
  STORE_SETTINGS_ID,
  TRANSLATABLE_ENTITIES,
  translatableEntity,
  type TranslatableEntity,
} from './registry.js';
import { normalizeValue, sourceHash } from './source-hash.js';

const MESSAGES = {
  ENTITY_TYPE_NOT_TRANSLATABLE: ['The entity type has no translations.', 404],
  TRANSLATION_LOCALE_INVALID: [
    'The language is not an active language of the environment, or it is the default.',
    422,
  ],
  FIELD_NOT_TRANSLATABLE: ['The field cannot be translated.', 422],
  TRANSLATION_NOT_FOUND: ['There is no translation for this entity and language.', 404],
} as const;

function translationError(
  code: keyof typeof MESSAGES,
  field?: string,
  details: Record<string, unknown> = {},
): ApiError {
  const [message, status] = MESSAGES[code];
  return new ApiError(
    {
      code,
      ...(field === undefined ? {} : { field }),
      message,
      messageKey: `errors.${code}`,
      details,
    },
    { status },
  );
}

type CoverageItem = {
  locale: string;
  entity_type: string;
  translatable_fields: number;
  translated_fields: number;
  outdated_fields: number;
  draft_fields: number;
  percent: number;
};

/**
 * F05 §8.6.3: coverage per (environment, locale, entity type), refreshed within a minute and
 * dropped on every translation write of this process (the 5 minute accuracy target of the spec).
 */
const COVERAGE_TTL_MS = 60_000;
const coverageCache = new Map<string, { at: number; item: CoverageItem }>();
export const invalidateCoverage = (environmentId: string): void => {
  for (const key of coverageCache.keys()) {
    if (key.startsWith(`${environmentId}|`)) coverageCache.delete(key);
  }
};

const ident = (name: string) => sql.raw(`"${name}"`);

type Values = Record<string, string | null>;
type StoredTranslation = {
  locale: string;
  values: Values;
  translated_by: 'human' | 'machine';
  status: 'draft' | 'published';
  source_hash: string;
  updated_at: Date;
  updated_by: string | null;
};
type Source = { uuid: string; display: string; values: Values };

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}
const actorOf = (context: OperationContext) => {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
};

function requirePermission(context: OperationContext, code: string): void {
  if (!context.principal.permissions.has(code)) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [code] } });
  }
}

function entityOf(entityType: string, context: OperationContext): TranslatableEntity {
  const reg = translatableEntity(entityType);
  if (!reg) throw translationError('ENTITY_TYPE_NOT_TRANSLATABLE', 'entity_type', { entityType });
  // BR-F05-42: translation permissions apply in addition to the entity's own read permission.
  requirePermission(context, reg.readPermission);
  return reg;
}

function uuidOf(reg: TranslatableEntity, entityId: string, context: OperationContext): string {
  if (reg.prefix === null) {
    if (entityId !== STORE_SETTINGS_ID) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'entity_id',
        details: { resource: reg.entityType },
      });
    }
    return environmentOf(context).id;
  }
  const uuid = decodePublicId(reg.prefix, entityId);
  if (!uuid) {
    throw new ApiError({
      code: 'NOT_FOUND',
      field: 'entity_id',
      details: { resource: reg.entityType },
    });
  }
  return uuid;
}

const publicIdOf = (reg: TranslatableEntity, uuid: string): string =>
  reg.prefix === null ? STORE_SETTINGS_ID : encodePublicId(reg.prefix, uuid);

const toIso = (value: unknown): string => new Date(value as string | Date).toISOString();

/** A Postgres unique violation (23505) of `constraint`, unwrapped from drizzle's query error. */
function violates(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (candidate.code === '23505') return candidate.constraint === constraint;
    current = candidate.cause;
  }
  return false;
}

export async function writeTranslationRow(
  scope: { environmentId: string; actor: { type: string; id: string | null } },
  reg: TranslatableEntity,
  uuid: string,
  locale: string,
  values: Values,
  status: 'draft' | 'published',
  hash: string,
): Promise<void> {
  const actor = scope.actor;
  const columns: { name: string; value: ReturnType<typeof sql> }[] = [];
  columns.push({ name: 'environment_id', value: sql`${scope.environmentId}::uuid` });
  if (reg.translationId !== 'environment_id') {
    columns.push({ name: reg.translationId, value: sql`${uuid}::uuid` });
  }
  columns.push({ name: 'locale', value: sql`${locale}` });
  for (const field of reg.fields) {
    columns.push({ name: field.name, value: sql`${values[field.name] ?? null}` });
  }
  columns.push(
    { name: 'translated_by', value: sql`'human'` },
    { name: 'status', value: sql`${status}` },
    { name: 'source_hash', value: sql`${hash}` },
    { name: 'updated_at', value: sql`now()` },
  );
  if (reg.hasUpdatedBy) {
    columns.push(
      { name: 'updated_by_type', value: sql`${actor.type}` },
      { name: 'updated_by_id', value: sql`${actor.id}::uuid` },
    );
  }
  const updates = columns
    .filter((column) => !reg.conflict.includes(column.name))
    .map((column) => sql`${ident(column.name)} = excluded.${ident(column.name)}`);
  await db.execute(
    sql`insert into ${ident(reg.translationTable)} (${sql.join(
      columns.map((column) => ident(column.name)),
      sql`, `,
    )})
        values (${sql.join(
          columns.map((column) => column.value),
          sql`, `,
        )})
        on conflict (${sql.join(
          reg.conflict.map((name) => ident(name)),
          sql`, `,
        )}) do update set ${sql.join(updates, sql`, `)}`,
  );
}

/** Text of a database value: strings and primitives as they are, anything else (null, objects) as empty. */
function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

export function translationsHandlers(deps: TranslationsDependencies) {
  const sourceColumns = (reg: TranslatableEntity, alias: string) =>
    sql.join(
      reg.fields.map(
        (field) => sql`${sql.raw(alias)}.${ident(field.name)} as ${ident(field.name)}`,
      ),
      sql`, `,
    );

  function valuesOf(reg: TranslatableEntity, row: Record<string, unknown>): Values {
    const values: Values = {};
    for (const field of reg.fields) {
      const value = row[field.name];
      values[field.name] = typeof value === 'string' ? value : null;
    }
    return values;
  }

  async function loadSource(reg: TranslatableEntity, uuid: string): Promise<Source | null> {
    const live = reg.liveCondition ? sql` and ${sql.raw(reg.liveCondition)}` : sql``;
    const { rows } = await db.execute(
      sql`select s.${ident(reg.sourceId)}::text as "__id", s.${ident(reg.displayField)} as "__display",
                 ${sourceColumns(reg, 's')}
          from ${ident(reg.sourceTable)} s
          where s.${ident(reg.sourceId)} = ${uuid}::uuid${live}`,
    );
    const row = rows[0];
    if (!row) return null;
    return { uuid, display: asText(row['__display']), values: valuesOf(reg, row) };
  }

  const translationColumns = (reg: TranslatableEntity) =>
    sql.join(
      [
        sql`t.${ident('locale')} as "__locale"`,
        sql`t.${ident('translated_by')} as "__translated_by"`,
        sql`t.${ident('status')} as "__status"`,
        sql`t.${ident('source_hash')} as "__source_hash"`,
        sql`t.${ident('updated_at')} as "__updated_at"`,
        reg.hasUpdatedBy
          ? sql`t."updated_by_id"::text as "__updated_by"`
          : sql`null as "__updated_by"`,
        sourceColumns(reg, 't'),
      ],
      sql`, `,
    );

  function storedOf(reg: TranslatableEntity, row: Record<string, unknown>): StoredTranslation {
    return {
      locale: asText(row['__locale']),
      values: valuesOf(reg, row),
      translated_by: row['__translated_by'] as 'human' | 'machine',
      status: row['__status'] as 'draft' | 'published',
      source_hash: String(row['__source_hash']),
      updated_at: new Date(row['__updated_at'] as string | Date),
      updated_by: typeof row['__updated_by'] === 'string' ? row['__updated_by'] : null,
    };
  }

  async function loadTranslations(
    reg: TranslatableEntity,
    uuid: string,
    locale?: string,
    lock = false,
  ): Promise<StoredTranslation[]> {
    const only = locale === undefined ? sql`` : sql` and t."locale" = ${locale}`;
    const { rows } = await db.execute(
      sql`select ${translationColumns(reg)}
          from ${ident(reg.translationTable)} t
          where t.${ident(reg.translationId)} = ${uuid}::uuid${only}
          order by t."locale"${lock ? sql` for update` : sql``}`,
    );
    return rows.map((row) => storedOf(reg, row));
  }

  function present(
    reg: TranslatableEntity,
    uuid: string,
    stored: StoredTranslation,
    currentHash: string,
  ): EntityTranslation {
    return {
      entity_type: reg.entityType,
      entity_id: publicIdOf(reg, uuid),
      locale: stored.locale,
      fields: stored.values,
      status: stored.status,
      translated_by: stored.translated_by,
      outdated: stored.source_hash !== currentHash,
      updated_at: stored.updated_at.toISOString(),
      updated_by: stored.updated_by,
    };
  }

  /** The target language must be an active environment language other than the default (BR-F05-33). */
  async function checkLocale(input: string): Promise<string> {
    const tag = canonicalLocaleTag(input) ?? input;
    const locales = await loadLocaleRefs();
    const found = locales.find((entry) => entry.locale === tag);
    if (!found || !found.is_active || found.is_default) {
      throw translationError('TRANSLATION_LOCALE_INVALID', 'locale', { locale: input });
    }
    return tag;
  }

  async function record(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    reg: TranslatableEntity,
    uuid: string,
    locale: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'translation', id: uuid, display: `${reg.entityType}:${locale}` },
      actor: context.principal.actor,
      before: before ?? null,
      after: after ?? null,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  async function announce(
    context: OperationContext,
    type: 'translation.updated' | 'translation.published' | 'translation.deleted',
    uuid: string,
    data: unknown,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: uuid },
      data,
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  type UpsertInput = {
    entity_type: string;
    entity_id: string;
    locale: string;
    fields: Record<string, string | null>;
    status?: 'draft' | 'published' | undefined;
    expected_updated_at?: string | undefined;
  };

  async function upsertOne(
    input: UpsertInput,
    context: OperationContext,
  ): Promise<EntityTranslation> {
    const reg = entityOf(input.entity_type, context);
    const uuid = uuidOf(reg, input.entity_id, context);
    const locale = await checkLocale(input.locale);

    const patch: Values = {};
    for (const [name, raw] of Object.entries(input.fields)) {
      const field = reg.fields.find((entry) => entry.name === name);
      if (!field)
        throw translationError('FIELD_NOT_TRANSLATABLE', `fields.${name}`, { field: name });
      const value = raw === null || raw === '' ? null : raw;
      if (value !== null && value.length > field.maxLength) {
        throw new ApiError({
          code: 'INVALID',
          field: `fields.${name}`,
          details: { max_length: field.maxLength },
        });
      }
      if (value !== null && field.pattern && !field.pattern.test(value)) {
        throw new ApiError({ code: 'INVALID_FORMAT', field: `fields.${name}` });
      }
      patch[name] = value;
    }

    const source = await loadSource(reg, uuid);
    if (!source) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'entity_id',
        details: { resource: reg.entityType },
      });
    }
    const existing = (await loadTranslations(reg, uuid, locale, true))[0];
    if (
      input.expected_updated_at !== undefined &&
      existing &&
      existing.updated_at.toISOString() !== toIso(input.expected_updated_at)
    ) {
      throw new ApiError({ code: 'CONFLICT', field: 'expected_updated_at' });
    }

    // A person's edit publishes by default (BR-F05-36); without `translations:publish` an
    // explicit `published` is refused and an omitted status becomes a draft.
    const mayPublish = context.principal.permissions.has('translations:publish');
    if (input.status === 'published') requirePermission(context, 'translations:publish');
    const status = input.status ?? (mayPublish ? 'published' : 'draft');

    const values: Values = {};
    for (const field of reg.fields) {
      values[field.name] =
        field.name in patch ? (patch[field.name] ?? null) : (existing?.values[field.name] ?? null);
    }
    const hash = sourceHash(source.values);
    try {
      await writeTranslationRow(
        { environmentId: environmentOf(context).id, actor: actorOf(context) },
        reg,
        uuid,
        locale,
        values,
        status,
        hash,
      );
    } catch (error) {
      const unique = reg.fields.find(
        (field) => field.uniqueIndex !== undefined && violates(error, field.uniqueIndex),
      );
      if (unique) throw new ApiError({ code: 'UNIQUE', field: `fields.${unique.name}` });
      throw error;
    }
    invalidateCoverage(environmentOf(context).id);

    const changed = reg.fields
      .map((field) => field.name)
      .filter((name) => normalizeValue(values[name]) !== normalizeValue(existing?.values[name]));
    const stored: StoredTranslation = {
      locale,
      values,
      translated_by: 'human',
      status,
      source_hash: hash,
      updated_at: new Date(),
      updated_by: actorOf(context).id,
    };
    const after = (await loadTranslations(reg, uuid, locale))[0] ?? stored;
    await record(
      context,
      'translation.upsert',
      existing ? 'update' : 'create',
      reg,
      uuid,
      locale,
      existing ? { locale, status: existing.status, fields: existing.values } : null,
      { locale, status, fields: values },
    );
    const data = {
      entity_type: reg.entityType,
      entity_id: publicIdOf(reg, uuid),
      locale,
      status,
      translated_by: 'human' as const,
      fields_changed: changed,
    };
    await announce(context, 'translation.updated', uuid, data);
    if (status === 'published' && existing?.status !== 'published') {
      await announce(context, 'translation.published', uuid, data);
    }
    return present(reg, uuid, after, hash);
  }

  const upsert: OperationHandler<typeof translationUpsert> = (input, context) =>
    upsertOne(input, context);

  type Failure = { code: string; message: string };
  const failureOf = (error: unknown): Failure => {
    if (error instanceof ApiError) {
      const first = error.items[0];
      return { code: first?.code ?? 'INVALID', message: first?.message ?? error.message };
    }
    throw error;
  };

  async function eachItem<T>(
    items: readonly T[],
    policy: 'reject_all' | 'skip_failed',
    run: (item: T) => Promise<void>,
  ) {
    const results: { index: number; ok: boolean; error?: Failure }[] = [];
    for (const [index, item] of items.entries()) {
      if (policy === 'reject_all') {
        await run(item);
        results.push({ index, ok: true });
        continue;
      }
      await db.execute(sql`savepoint translation_item`);
      try {
        await run(item);
        await db.execute(sql`release savepoint translation_item`);
        results.push({ index, ok: true });
      } catch (error) {
        const failure = failureOf(error);
        await db.execute(sql`rollback to savepoint translation_item`);
        results.push({ index, ok: false, error: failure });
      }
    }
    return { results };
  }

  const bulkUpsert: OperationHandler<typeof translationBulkUpsert> = (input, context) =>
    eachItem(input.items, input.error_policy, async (item) => {
      await upsertOne(item, context);
    });

  type Target = { entity_type: string; entity_id: string; locale: string };

  async function loadTarget(target: Target, context: OperationContext) {
    const reg = entityOf(target.entity_type, context);
    const uuid = uuidOf(reg, target.entity_id, context);
    const locale = canonicalLocaleTag(target.locale) ?? target.locale;
    const source = await loadSource(reg, uuid);
    const stored = (await loadTranslations(reg, uuid, locale, true))[0];
    if (!source || !stored) throw translationError('TRANSLATION_NOT_FOUND', 'locale', { locale });
    return { reg, uuid, locale, source, stored };
  }

  async function setStatus(
    target: Target,
    context: OperationContext,
    status: 'draft' | 'published',
    operation: string,
  ): Promise<void> {
    const { reg, uuid, locale, stored } = await loadTarget(target, context);
    if (stored.status === status) return;
    invalidateCoverage(environmentOf(context).id);
    await db.execute(
      sql`update ${ident(reg.translationTable)} set "status" = ${status}, "updated_at" = now()
          where ${ident(reg.translationId)} = ${uuid}::uuid and "locale" = ${locale}`,
    );
    await record(
      context,
      operation,
      'update',
      reg,
      uuid,
      locale,
      { status: stored.status },
      { status },
    );
    const data = {
      entity_type: reg.entityType,
      entity_id: publicIdOf(reg, uuid),
      locale,
      status,
      translated_by: stored.translated_by,
      fields_changed: [],
    };
    await announce(context, 'translation.updated', uuid, data);
    if (status === 'published') await announce(context, 'translation.published', uuid, data);
  }

  const publish: OperationHandler<typeof translationPublish> = (input, context) =>
    eachItem(input.items, 'skip_failed', (item) =>
      setStatus(item, context, 'published', 'translation.publish'),
    );
  const unpublish: OperationHandler<typeof translationUnpublish> = (input, context) =>
    eachItem(input.items, 'skip_failed', (item) =>
      setStatus(item, context, 'draft', 'translation.unpublish'),
    );

  const markUpToDate: OperationHandler<typeof translationMarkUpToDate> = (input, context) =>
    eachItem(input.items, 'skip_failed', async (item) => {
      const { reg, uuid, locale, source, stored } = await loadTarget(item, context);
      const hash = sourceHash(source.values);
      if (hash === stored.source_hash) return;
      invalidateCoverage(environmentOf(context).id);
      await db.execute(
        sql`update ${ident(reg.translationTable)} set "source_hash" = ${hash}, "updated_at" = now()
            where ${ident(reg.translationId)} = ${uuid}::uuid and "locale" = ${locale}`,
      );
      await record(
        context,
        'translation.mark_up_to_date',
        'update',
        reg,
        uuid,
        locale,
        { source_hash: stored.source_hash },
        { source_hash: hash },
      );
      await announce(context, 'translation.updated', uuid, {
        entity_type: reg.entityType,
        entity_id: publicIdOf(reg, uuid),
        locale,
        status: stored.status,
        translated_by: stored.translated_by,
        fields_changed: [],
      });
    });

  const remove: OperationHandler<typeof translationDelete> = async (input, context) => {
    const { reg, uuid, locale, stored } = await loadTarget(input, context);
    invalidateCoverage(environmentOf(context).id);
    await db.execute(
      sql`delete from ${ident(reg.translationTable)}
          where ${ident(reg.translationId)} = ${uuid}::uuid and "locale" = ${locale}`,
    );
    await record(
      context,
      'translation.delete',
      'delete',
      reg,
      uuid,
      locale,
      { locale, status: stored.status, fields: stored.values },
      null,
    );
    await announce(context, 'translation.deleted', uuid, {
      entity_type: reg.entityType,
      entity_id: publicIdOf(reg, uuid),
      locale,
    });
    return { ok: true };
  };

  const get: OperationHandler<typeof translationGet> = async (input, context) => {
    const reg = entityOf(input.entity_type, context);
    const uuid = uuidOf(reg, input.entity_id, context);
    const source = await loadSource(reg, uuid);
    if (!source) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'entity_id',
        details: { resource: reg.entityType },
      });
    }
    const locale =
      input.locale === undefined ? undefined : (canonicalLocaleTag(input.locale) ?? input.locale);
    const hash = sourceHash(source.values);
    const rows = await loadTranslations(reg, uuid, locale);
    return {
      source: source.values,
      source_hash: hash,
      field_limits: Object.fromEntries(reg.fields.map((field) => [field.name, field.maxLength])),
      display_name: source.display,
      translations: rows.map((row) => present(reg, uuid, row, hash)),
    };
  };

  type Row = {
    uuid: string;
    display: string;
    values: Values;
    stored: StoredTranslation | null;
  };

  /** Every live entity of the type with its translation in one language (capped; F05.10 caches). */
  async function loadRows(reg: TranslatableEntity, locale: string): Promise<Row[]> {
    const live = reg.liveCondition ? sql`where ${sql.raw(reg.liveCondition)}` : sql``;
    const translated = sql.join(
      reg.fields.map((field) => sql`t.${ident(field.name)} as ${ident(`t_${field.name}`)}`),
      sql`, `,
    );
    const { rows } = await db.execute(
      sql`select s.${ident(reg.sourceId)}::text as "__id", s.${ident(reg.displayField)} as "__display",
                 ${sourceColumns(reg, 's')},
                 t."locale" as "__locale", t."translated_by" as "__translated_by", t."status" as "__status",
                 t."source_hash" as "__source_hash", t."updated_at" as "__updated_at",
                 ${reg.hasUpdatedBy ? sql`t."updated_by_id"::text` : sql`null`} as "__updated_by",
                 ${translated}
          from ${ident(reg.sourceTable)} s
          left join ${ident(reg.translationTable)} t
            on t.${ident(reg.translationId)} = s.${ident(reg.sourceId)} and t."locale" = ${locale}
          ${live}
          limit 5000`,
    );
    return rows.map((row) => {
      const translatedValues: Values = {};
      for (const field of reg.fields) {
        const value = row[`t_${field.name}`];
        translatedValues[field.name] = typeof value === 'string' ? value : null;
      }
      const stored: StoredTranslation | null =
        row['__locale'] === null || row['__locale'] === undefined
          ? null
          : {
              locale: asText(row['__locale']),
              values: translatedValues,
              translated_by: row['__translated_by'] as 'human' | 'machine',
              status: row['__status'] as 'draft' | 'published',
              source_hash: String(row['__source_hash']),
              updated_at: new Date(row['__updated_at'] as string | Date),
              updated_by: typeof row['__updated_by'] === 'string' ? row['__updated_by'] : null,
            };
      return {
        uuid: String(row['__id']),
        display: asText(row['__display']),
        values: valuesOf(reg, row),
        stored,
      };
    });
  }

  const stateOf = (row: Row): 'missing' | 'outdated' | 'draft' | 'published' => {
    if (!row.stored) return 'missing';
    if (row.stored.source_hash !== sourceHash(row.values)) return 'outdated';
    return row.stored.status;
  };

  const list: OperationHandler<typeof translationList> = async (input, context) => {
    const reg = entityOf(input.entity_type, context);
    const locale = canonicalLocaleTag(input.locale) ?? input.locale;
    let rows = await loadRows(reg, locale);
    if (input.ids) {
      const wanted = new Set(input.ids);
      rows = rows.filter((row) => wanted.has(publicIdOf(reg, row.uuid)));
    }
    if (input.search) {
      const needle = input.search.toLowerCase();
      rows = rows.filter((row) => row.display.toLowerCase().includes(needle));
    }
    if (input.state === 'machine')
      rows = rows.filter((row) => row.stored?.translated_by === 'machine');
    else if (input.state) rows = rows.filter((row) => stateOf(row) === input.state);
    rows.sort((a, b) =>
      input.sort === 'updated_at'
        ? (b.stored?.updated_at.getTime() ?? 0) - (a.stored?.updated_at.getTime() ?? 0)
        : a.display.localeCompare(b.display),
    );
    const offset = input.after ? Number.parseInt(input.after, 10) || 0 : 0;
    const page = rows.slice(offset, offset + input.first);
    return {
      items: page.map((row) => {
        const hash = sourceHash(row.values);
        return {
          entity_id: publicIdOf(reg, row.uuid),
          display_name: row.display,
          admin_url: reg.adminUrl(publicIdOf(reg, row.uuid)),
          source: row.values,
          translation: row.stored ? present(reg, row.uuid, row.stored, hash) : null,
          state: stateOf(row),
        };
      }),
      next_cursor: offset + input.first < rows.length ? String(offset + input.first) : null,
    };
  };

  const coverage: OperationHandler<typeof translationCoverage> = async (input, context) => {
    const locales = (await loadLocaleRefs()).filter(
      (entry) => entry.is_active && !entry.is_default,
    );
    const wanted = input.locale ? (canonicalLocaleTag(input.locale) ?? input.locale) : null;
    const items: CoverageItem[] = [];
    const types = input.entity_type ? [entityOf(input.entity_type, context)] : [];
    if (!input.entity_type) {
      for (const reg of TRANSLATABLE_ENTITIES) {
        if (context.principal.permissions.has(reg.readPermission)) types.push(reg);
      }
    }
    const environmentId = environmentOf(context).id;
    for (const entry of locales) {
      if (wanted && entry.locale !== wanted) continue;
      for (const reg of types) {
        const key = `${environmentId}|${entry.locale}|${reg.entityType}`;
        const cached = coverageCache.get(key);
        if (cached && Date.now() - cached.at < COVERAGE_TTL_MS) {
          items.push(cached.item);
          continue;
        }
        let translatable = 0;
        let translated = 0;
        let outdated = 0;
        let drafts = 0;
        for (const row of await loadRows(reg, entry.locale)) {
          const outOfDate =
            row.stored !== null && row.stored.source_hash !== sourceHash(row.values);
          for (const field of reg.fields) {
            if (normalizeValue(row.values[field.name]) === null) continue;
            translatable += 1;
            if (!row.stored || normalizeValue(row.stored.values[field.name]) === null) continue;
            if (outOfDate) outdated += 1;
            else if (row.stored.status === 'draft') drafts += 1;
            else translated += 1;
          }
        }
        const item: CoverageItem = {
          locale: entry.locale,
          entity_type: reg.entityType,
          translatable_fields: translatable,
          translated_fields: translated,
          outdated_fields: outdated,
          draft_fields: drafts,
          percent: translatable === 0 ? 0 : Math.round((translated / translatable) * 1000) / 10,
        };
        coverageCache.set(key, { at: Date.now(), item });
        items.push(item);
      }
    }
    return { items };
  };

  return {
    get,
    list,
    upsert,
    bulkUpsert,
    publish,
    unpublish,
    remove,
    markUpToDate,
    coverage,
    internals: { loadRows, loadTranslations },
  };
}
