import {
  ApiError,
  ExchangeRateNotFoundError,
  ExchangeRateSettingsSchema,
  isAnomaly,
  lookupRate,
  parseRate,
  formatRate,
  type ExchangeRate,
  type ExchangeRateSettings,
  type FindRate,
  type exchangeRateCreate,
  type exchangeRateDelete,
  type exchangeRateLatest,
  type exchangeRateList,
  type exchangeRateSettingsGet,
  type exchangeRateSettingsUpdate,
  type exchangeRateSyncNow,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { ExchangeRatesDependencies } from './ports.js';

const MESSAGES = {
  EXCHANGE_RATE_INVALID: ['The exchange rate is not valid.', 422],
  EXCHANGE_RATE_NOT_FOUND: ['No exchange rate is available for the pair.', 422],
  EXCHANGE_RATE_PROVIDER_NOT_CONFIGURED: [
    'No rate provider is configured for automatic sync.',
    409,
  ],
} as const;

function rateError(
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

/** Defaults of §5.1.6 for what a stored object leaves out. */
function withDefaults(stored: Record<string, unknown>): ExchangeRateSettings {
  return ExchangeRateSettingsSchema.parse({
    provider: 'manual',
    connection_id: null,
    base_currency: null,
    sync_schedule: 'off',
    sync_time_local: null,
    pairs: [],
    derive_inverse: true,
    derive_cross_via_base: true,
    ...stored,
  });
}

type RateRow = typeof schema.exchangeRate.$inferSelect;

/** The local calendar date of an instant in the store's time zone (`effective_on`). */
export function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
  return parts;
}

export function exchangeRatesHandlers(deps: ExchangeRatesDependencies) {
  async function storeRow() {
    const row = (await db.select().from(schema.storeSettings).limit(1))[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND', details: { resource: 'store_settings' } });
    return row;
  }

  async function settingsOf(): Promise<ExchangeRateSettings> {
    return withDefaults((await storeRow()).exchange_rate_settings as Record<string, unknown>);
  }

  async function activeCurrencies(codes: readonly string[], field: string): Promise<void> {
    const found = await db.execute<{ code: string }>(
      sql`select code from currency where code in (${sql.join(
        codes.map((code) => sql`${code}`),
        sql`, `,
      )})`,
    );
    const known = new Set(found.rows.map((row) => row.code));
    const missing = codes.filter((code) => !known.has(code));
    if (missing.length > 0) {
      throw new ApiError({ code: 'INVALID_REFERENCE', field, details: { currencies: missing } });
    }
  }

  function present(row: RateRow, previous: string | null): ExchangeRate {
    return {
      base_currency: row.base_currency,
      quote_currency: row.quote_currency,
      rate: row.rate,
      source: row.source,
      provider: row.provider,
      effective_from: new Date(row.effective_from).toISOString(),
      effective_on: row.effective_on,
      fetched_at: row.fetched_at ? new Date(row.fetched_at).toISOString() : null,
      note: row.note,
      anomaly: isAnomaly(previous, row.rate),
      created_at: new Date(row.created_at).toISOString(),
    };
  }

  async function previousRate(row: RateRow): Promise<string | null> {
    const found = await db.execute<{ rate: string }>(
      sql`select rate::text as rate from exchange_rate
          where base_currency = ${row.base_currency} and quote_currency = ${row.quote_currency}
            and effective_from < ${new Date(row.effective_from).toISOString()}::timestamptz
          order by effective_from desc limit 1`,
    );
    return found.rows[0]?.rate ?? null;
  }

  const find: FindRate = async (base, quote, at) => {
    const found = await db.execute<{ rate: string; effective_from: Date }>(
      sql`select rate::text as rate, effective_from from exchange_rate
          where base_currency = ${base} and quote_currency = ${quote}
            and effective_from <= ${at.toISOString()}::timestamptz
          order by effective_from desc limit 1`,
    );
    const hit = found.rows[0];
    return hit ? { rate: hit.rate, effective_from: new Date(hit.effective_from) } : null;
  };

  async function announce(
    context: OperationContext,
    rows: RateRow[],
    anomalies: { base: string; quote: string }[],
  ): Promise<void> {
    const first = rows[0];
    if (!first) return;
    await emitEvent({
      type: 'exchange_rate.updated',
      subject: { id: first.id },
      data: {
        pairs: rows.map((row) => ({
          base: row.base_currency,
          quote: row.quote_currency,
          rate: row.rate,
          effective_from: new Date(row.effective_from).toISOString(),
          source: row.source,
        })),
        anomalies,
      },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    row: RateRow,
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: {
        type: 'exchange_rate',
        id: row.id,
        display: `${row.base_currency}/${row.quote_currency}`,
      },
      actor: context.principal.actor,
      before: action === 'delete' ? (row as unknown as Record<string, unknown>) : null,
      after: action === 'delete' ? null : (row as unknown as Record<string, unknown>),
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  const settingsGet: OperationHandler<typeof exchangeRateSettingsGet> = () => settingsOf();

  const settingsUpdate: OperationHandler<typeof exchangeRateSettingsUpdate> = async (
    input,
    context,
  ) => {
    const current = await settingsOf();
    const patch = Object.fromEntries(
      Object.entries(input).filter(
        ([key, value]) => value !== undefined && key !== 'expected_version',
      ),
    ) as Partial<ExchangeRateSettings>;
    const next: ExchangeRateSettings = { ...current, ...patch };
    // ECB publishes against EUR and NBP against PLN: the base follows unless set explicitly.
    if (input.provider === 'ecb' && input.base_currency === undefined) next.base_currency = 'EUR';
    if (input.provider === 'nbp' && input.base_currency === undefined) next.base_currency = 'PLN';
    if (
      ['openexchangerates', 'fixer', 'integration'].includes(next.provider) &&
      !next.connection_id
    ) {
      throw new ApiError({
        code: 'REQUIRED',
        field: 'connection_id',
        details: { reason: 'provider_needs_connection' },
      });
    }
    const codes = [
      ...new Set([...next.pairs.flat(), ...(next.base_currency ? [next.base_currency] : [])]),
    ];
    if (codes.length > 0) await activeCurrencies(codes, 'pairs');
    for (const [index, [base, quote]] of next.pairs.entries()) {
      if (base === quote) {
        throw new ApiError({
          code: 'INVALID',
          field: `pairs[${String(index)}]`,
          details: { reason: 'same_currency' },
        });
      }
    }
    const before = await storeRow();
    await db
      .update(schema.storeSettings)
      .set({
        exchange_rate_settings: next as unknown as Record<string, unknown>,
        version: sql`${schema.storeSettings.version} + 1`,
        updated_by_type: context.principal.actor.type as 'user',
        updated_by_id: context.principal.actor.id,
      })
      .where(sql`${schema.storeSettings.environment_id} = ${before.environment_id}`);
    const environment = environmentOf(context);
    await deps.audit.write({
      operation: 'exchange_rate_settings.update',
      action: 'update',
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: {
        type: 'store_settings',
        id: before.environment_id,
        display: 'exchange_rate_settings',
      },
      actor: context.principal.actor,
      before: { exchange_rate_settings: current },
      after: { exchange_rate_settings: next },
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
    return next;
  };

  const list: OperationHandler<typeof exchangeRateList> = async (input) => {
    const where = [sql`true`];
    if (input.base) where.push(sql`base_currency = ${input.base}`);
    if (input.quote) where.push(sql`quote_currency = ${input.quote}`);
    if (input.source) where.push(sql`source = ${input.source}`);
    if (input.from) where.push(sql`effective_from >= ${input.from}::timestamptz`);
    if (input.to) where.push(sql`effective_from <= ${input.to}::timestamptz`);
    const found = await db.execute<
      Record<string, unknown> & { previous: string | null; rate: string }
    >(
      sql`select * from (
            select e.*, e.rate::text as rate_text,
                   lag(e.rate::text) over (
                     partition by e.base_currency, e.quote_currency order by e.effective_from
                   ) as previous
            from exchange_rate e
          ) x
          where ${sql.join(where, sql` and `)}
          order by effective_from desc, base_currency, quote_currency
          limit ${input.first}`,
    );
    return {
      items: found.rows.map((raw) => {
        const row = {
          ...raw,
          rate: String(raw['rate_text']),
          effective_from: new Date(raw['effective_from'] as string),
          fetched_at: raw['fetched_at'] ? new Date(raw['fetched_at'] as string) : null,
          created_at: new Date(raw['created_at'] as string),
        } as unknown as RateRow;
        return present(row, raw.previous);
      }),
    };
  };

  const latest: OperationHandler<typeof exchangeRateLatest> = async (input) => {
    const settings = await settingsOf();
    const at = input.at ? new Date(input.at) : new Date();
    const items = [];
    for (const quote of input.quotes) {
      try {
        const found = await lookupRate(find, settings, input.base, quote, at);
        items.push({
          base: input.base,
          quote,
          rate: found.rate,
          effective_from: found.effective_from ? found.effective_from.toISOString() : null,
          derived: found.derived,
        });
      } catch (error) {
        if (error instanceof ExchangeRateNotFoundError) {
          throw rateError('EXCHANGE_RATE_NOT_FOUND', 'quotes', {
            base: error.base,
            quote: error.quote,
            at: error.at.toISOString(),
          });
        }
        throw error;
      }
    }
    return { items };
  };

  const create: OperationHandler<typeof exchangeRateCreate> = async (input, context) => {
    const environment = environmentOf(context);
    if (input.base === input.quote) {
      throw rateError('EXCHANGE_RATE_INVALID', 'quote', { reason: 'same_currency' });
    }
    const scaled = parseRate(input.rate);
    if (scaled <= 0n || scaled > 1_000_000_000n * 10n ** 10n) {
      throw rateError('EXCHANGE_RATE_INVALID', 'rate', { reason: 'out_of_range' });
    }
    await activeCurrencies([input.base, input.quote], 'base');
    const effective = input.effective_from ? new Date(input.effective_from) : new Date();
    const store = await storeRow();
    const actor = actorOf(context);
    let row: RateRow;
    try {
      row = (
        await db
          .insert(schema.exchangeRate)
          .values({
            environment_id: environment.id,
            base_currency: input.base,
            quote_currency: input.quote,
            rate: formatRate(scaled),
            source: 'manual',
            effective_from: effective,
            effective_on: localDate(effective, store.timezone),
            note: input.note ?? null,
            created_by_type: actor.type,
            created_by_id: actor.id,
          })
          .returning()
      )[0] as RateRow;
    } catch (error) {
      const code =
        (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
      if (code === '23505') {
        throw new ApiError({ code: 'UNIQUE', field: 'effective_from' });
      }
      throw error;
    }
    const previous = await previousRate(row);
    const result = present(row, previous);
    await announce(
      context,
      [row],
      result.anomaly ? [{ base: input.base, quote: input.quote }] : [],
    );
    await audit(context, 'exchange_rate.create', 'create', row);
    return result;
  };

  const remove: OperationHandler<typeof exchangeRateDelete> = async (input, context) => {
    const effective = new Date(input.effective_from);
    const found = await db.execute<{ id: string }>(
      sql`select id from exchange_rate
          where base_currency = ${input.base} and quote_currency = ${input.quote}
            and effective_from = ${effective.toISOString()}::timestamptz for update`,
    );
    const id = found.rows[0]?.id;
    if (!id) throw new ApiError({ code: 'NOT_FOUND', details: { resource: 'exchange_rate' } });
    if (await deps.usage.isReferenced(input.base, input.quote, effective)) {
      throw new ApiError({ code: 'DEPENDENCY', details: { used_by: 'channel_price_rule_run' } });
    }
    const row = (
      await db
        .select()
        .from(schema.exchangeRate)
        .where(sql`id = ${id}`)
    )[0] as RateRow;
    await db.delete(schema.exchangeRate).where(sql`id = ${id}`);
    await audit(context, 'exchange_rate.delete', 'delete', row);
    return { ok: true };
  };

  const syncNow: OperationHandler<typeof exchangeRateSyncNow> = async (_input, context) => {
    const environment = environmentOf(context);
    const settings = await settingsOf();
    const provider = deps.providers.get(settings.provider);
    if (!provider || settings.pairs.length === 0) {
      throw rateError('EXCHANGE_RATE_PROVIDER_NOT_CONFIGURED', 'provider', {
        provider: settings.provider,
        pairs: settings.pairs.length,
      });
    }
    const fetched = await provider.fetch(settings.pairs);
    const store = await storeRow();
    const inserted: RateRow[] = [];
    const anomalies: { base: string; quote: string }[] = [];
    for (const item of fetched) {
      const previous = (
        await db.execute<{ rate: string }>(
          sql`select rate::text as rate from exchange_rate
              where base_currency = ${item.base} and quote_currency = ${item.quote}
                and effective_from < ${item.effective_from.toISOString()}::timestamptz
              order by effective_from desc limit 1`,
        )
      ).rows[0]?.rate;
      // Idempotent on (base, quote, effective_from): a second run for the same reference date adds nothing.
      const rows = await db
        .insert(schema.exchangeRate)
        .values({
          environment_id: environment.id,
          base_currency: item.base,
          quote_currency: item.quote,
          rate: item.rate,
          source: 'provider',
          provider: provider.key,
          effective_from: item.effective_from,
          effective_on: localDate(item.effective_from, store.timezone),
          fetched_at: new Date(),
          created_by_type: 'system',
        })
        .onConflictDoNothing()
        .returning();
      const row = rows[0];
      if (row) {
        inserted.push(row);
        if (isAnomaly(previous ?? null, item.rate)) {
          anomalies.push({ base: item.base, quote: item.quote });
        }
      }
    }
    if (inserted.length > 0) {
      await announce(context, inserted, anomalies);
      for (const row of inserted) await audit(context, 'exchange_rate.sync_now', 'create', row);
    }
    return { job_id: newId(), inserted: inserted.length, anomalies: anomalies.length };
  };

  return {
    settingsGet,
    settingsUpdate,
    list,
    latest,
    create,
    remove,
    syncNow,
  };
}
