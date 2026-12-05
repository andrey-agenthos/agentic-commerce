import {
  ApiError,
  encodePublicId,
  type EnvironmentLocale,
  type environmentLocaleAdd,
  type environmentLocaleChangeDefault,
  type environmentLocaleList,
  type environmentLocaleRemove,
  type environmentLocaleUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  englishName,
  knownLocale,
  localeSubjectId,
  nativeName,
  textDirection,
} from './locale-data.js';
import { MAX_ENVIRONMENT_LOCALES, type LocalesDependencies } from './ports.js';

type Row = typeof schema.environmentLocale.$inferSelect;

const MESSAGES = {
  LOCALE_UNKNOWN: ['The language is not in the CLDR locale list.', 422],
  LOCALE_FALLBACK_CYCLE: ['The fallback would lead back to the language itself.', 422],
  LOCALE_IN_USE_BY_CHANNEL: ['A channel still uses this language.', 409],
  DEFAULT_LOCALE: ['The default language cannot be changed this way.', 409],
  DEFAULT_LOCALE_COVERAGE_TOO_LOW: [
    'The new default language does not cover enough of the content yet.',
    409,
  ],
  DEFAULT_LOCALE_CHANGE_REQUIRES_OPERATION: [
    'The default language changes with environment_locale.change_default.',
    409,
  ],
} as const;

function localeError(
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

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function actorOf(context: OperationContext) {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
}

function canonical(input: string, field: string): string {
  const tag = knownLocale(input);
  if (tag === null) throw localeError('LOCALE_UNKNOWN', field);
  return tag;
}

export function localesHandlers(deps: LocalesDependencies) {
  async function usage(): Promise<Map<string, { id: string; name: string }[]>> {
    const rows = await db.execute<{ locale: string; id: string; name: string }>(
      sql`select cl.locale, c.id, c.name
          from channel_locale cl join channel c on c.id = cl.channel_id
          where c.status <> 'deleting' order by c.sort_order, lower(c.name)`,
    );
    const out = new Map<string, { id: string; name: string }[]>();
    for (const row of rows.rows) {
      const list = out.get(row.locale) ?? [];
      list.push({ id: encodePublicId('chn', row.id), name: row.name });
      out.set(row.locale, list);
    }
    return out;
  }

  function present(row: Row, used: { id: string; name: string }[]): EnvironmentLocale {
    return {
      locale: row.locale,
      is_default: row.is_default,
      display_name: row.display_name,
      effective_name: row.display_name ?? englishName(row.locale),
      native_name: nativeName(row.locale),
      fallback_locale: row.fallback_locale,
      is_active: row.is_active,
      text_direction: row.text_direction,
      sort_order: row.sort_order,
      used_by_channels: used,
      // Filled from the coverage cache once translations exist (F05.9, F05.10).
      coverage: null,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  async function load(locale: string, field = 'locale', lock = false): Promise<Row> {
    const tag = canonical(locale, field);
    const query = db
      .select()
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.locale} = ${tag}`)
      .limit(1);
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field, details: { resource: 'locale' } });
    return row;
  }

  async function view(row: Row): Promise<EnvironmentLocale> {
    const used = (await usage()).get(row.locale) ?? [];
    return present(row, used);
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    before: Row | null,
    after: Row | null,
  ): Promise<void> {
    const environment = environmentOf(context);
    const row = (after ?? before) as Row;
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: {
        type: 'environment_locale',
        id: localeSubjectId(environment.id, row.locale),
        display: row.locale,
      },
      actor: context.principal.actor,
      before: before ? before : null,
      after: after ? after : null,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  async function announce(
    context: OperationContext,
    type:
      | 'environment_locale.added'
      | 'environment_locale.updated'
      | 'environment_locale.removed'
      | 'environment_locale.default_changed',
    locale: string,
    data: unknown,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: localeSubjectId(environmentOf(context).id, locale) },
      data: data,
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  /** The fallback must be an environment locale and must not lead back to `locale`. */
  async function checkFallback(locale: string, fallback: string | null): Promise<string | null> {
    if (fallback === null) return null;
    const tag = canonical(fallback, 'fallback_locale');
    if (tag === locale) throw localeError('LOCALE_FALLBACK_CYCLE', 'fallback_locale');
    const rows = await db
      .select({
        locale: schema.environmentLocale.locale,
        fallback: schema.environmentLocale.fallback_locale,
      })
      .from(schema.environmentLocale);
    const byLocale = new Map(rows.map((row) => [row.locale, row.fallback]));
    if (!byLocale.has(tag)) {
      throw new ApiError({
        code: 'INVALID_REFERENCE',
        field: 'fallback_locale',
        details: { locale: tag },
      });
    }
    for (let at: string | null | undefined = tag, hops = 0; at && hops < 60; hops += 1) {
      if (at === locale) throw localeError('LOCALE_FALLBACK_CYCLE', 'fallback_locale');
      at = byLocale.get(at);
    }
    return tag;
  }

  const list: OperationHandler<typeof environmentLocaleList> = async () => {
    const used = await usage();
    const rows = await db
      .select()
      .from(schema.environmentLocale)
      .orderBy(
        sql`${schema.environmentLocale.is_default} desc`,
        schema.environmentLocale.sort_order,
        schema.environmentLocale.locale,
      );
    return { items: rows.map((row) => present(row, used.get(row.locale) ?? [])) };
  };

  const add: OperationHandler<typeof environmentLocaleAdd> = async (input, context) => {
    const environment = environmentOf(context);
    const locale = canonical(input.locale, 'locale');
    const count =
      (await db.execute<{ n: number }>(sql`select count(*)::int as n from environment_locale`))
        .rows[0]?.n ?? 0;
    const plan = await deps.limits.maxLocales();
    const max = Math.min(plan ?? MAX_ENVIRONMENT_LOCALES, MAX_ENVIRONMENT_LOCALES);
    if (count >= max) {
      throw new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', details: { limit: 'locales.max', max } });
    }
    const existing = await db
      .select()
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.locale} = ${locale}`)
      .limit(1);
    if (existing[0]) throw new ApiError({ code: 'UNIQUE', field: 'locale' });
    const fallback = await checkFallback(locale, input.fallback_locale ?? null);
    const actor = context.principal.actor;
    const inserted = await db
      .insert(schema.environmentLocale)
      .values({
        environment_id: environment.id,
        locale,
        is_default: false,
        is_active: true,
        display_name: input.display_name ?? null,
        fallback_locale: fallback,
        text_direction: textDirection(locale),
        sort_order: input.sort_order ?? count,
        created_by_type: actor.type as 'user',
        created_by_id: actor.id,
        updated_by_type: actor.type as 'user',
        updated_by_id: actor.id,
      })
      .returning();
    const row = inserted[0] as Row;
    const result = await view(row);
    await announce(context, 'environment_locale.added', locale, result);
    await audit(context, 'environment_locale.add', 'create', null, row);
    return result;
  };

  const update: OperationHandler<typeof environmentLocaleUpdate> = async (input, context) => {
    const current = await load(input.locale, 'locale', true);
    if (current.is_default) {
      if (input.is_active === false) throw localeError('DEFAULT_LOCALE', 'is_active');
      if (input.fallback_locale) {
        throw new ApiError({
          code: 'INVALID',
          field: 'fallback_locale',
          details: { reason: 'default_locale_has_no_fallback' },
        });
      }
    }
    if (input.is_active === false && current.is_active) {
      const used = (await usage()).get(current.locale) ?? [];
      if (used.length > 0) {
        throw localeError('LOCALE_IN_USE_BY_CHANNEL', 'is_active', {
          channels: used.map((channel) => channel.id),
        });
      }
    }
    const fallback =
      input.fallback_locale === undefined
        ? current.fallback_locale
        : await checkFallback(current.locale, input.fallback_locale);
    const actor = context.principal.actor;
    const updated = await db
      .update(schema.environmentLocale)
      .set({
        ...(input.display_name === undefined ? {} : { display_name: input.display_name }),
        fallback_locale: fallback,
        ...(input.is_active === undefined ? {} : { is_active: input.is_active }),
        ...(input.sort_order === undefined ? {} : { sort_order: input.sort_order }),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.environmentLocale.locale} = ${current.locale}`)
      .returning();
    const row = updated[0] as Row;
    const result = await view(row);
    await announce(context, 'environment_locale.updated', row.locale, result);
    await audit(context, 'environment_locale.update', 'update', current, row);
    return result;
  };

  const remove: OperationHandler<typeof environmentLocaleRemove> = async (input, context) => {
    const current = await load(input.locale, 'locale', true);
    if (current.is_default) throw localeError('DEFAULT_LOCALE', 'locale');
    const used = (await usage()).get(current.locale) ?? [];
    if (used.length > 0) {
      throw new ApiError({
        code: 'DEPENDENCY',
        field: 'locale',
        details: { channels: used.map((channel) => channel.id) },
      });
    }
    await db
      .update(schema.environmentLocale)
      .set({ fallback_locale: null })
      .where(sql`${schema.environmentLocale.fallback_locale} = ${current.locale}`);
    await db
      .delete(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.locale} = ${current.locale}`);
    await announce(context, 'environment_locale.removed', current.locale, {
      locale: current.locale,
    });
    await audit(context, 'environment_locale.remove', 'delete', current, null);
    return { ok: true };
  };

  const changeDefault: OperationHandler<typeof environmentLocaleChangeDefault> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const target = await load(input.locale, 'locale', true);
    if (target.is_default || !target.is_active) {
      throw new ApiError({
        code: 'INVALID',
        field: 'locale',
        details: { reason: target.is_default ? 'already_default' : 'locale_inactive' },
      });
    }
    const previous = (
      await db
        .select()
        .from(schema.environmentLocale)
        .where(sql`${schema.environmentLocale.is_default}`)
        .for('update')
    )[0] as Row;
    const coverage = await deps.swap.coverage(target.locale);
    const low = Object.entries(coverage).filter(([, percent]) => percent !== null && percent < 95);
    if (low.length > 0 && input.force !== true) {
      throw localeError('DEFAULT_LOCALE_COVERAGE_TOO_LOW', 'locale', { coverage });
    }
    const swapped = await deps.swap.swap({
      environmentId: environment.id,
      actor: actorOf(context),
      from: previous.locale,
      to: target.locale,
      markExistingUpToDate: input.mark_existing_up_to_date === true,
    });
    const actor = context.principal.actor;
    // The unique index allows one default: clear the old flag first.
    await db
      .update(schema.environmentLocale)
      .set({ is_default: false, updated_by_type: actor.type, updated_by_id: actor.id })
      .where(sql`${schema.environmentLocale.locale} = ${previous.locale}`);
    const updated = await db
      .update(schema.environmentLocale)
      .set({
        is_default: true,
        is_active: true,
        fallback_locale: null,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.environmentLocale.locale} = ${target.locale}`)
      .returning();
    const row = updated[0] as Row;
    const data = { from: previous.locale, to: target.locale, swapped };
    await announce(context, 'environment_locale.default_changed', target.locale, data);
    await audit(context, 'environment_locale.change_default', 'update', target, row);
    return { bulk_operation_id: null, status: 'completed' as const, ...data };
  };

  return { list, add, update, remove, changeDefault };
}
