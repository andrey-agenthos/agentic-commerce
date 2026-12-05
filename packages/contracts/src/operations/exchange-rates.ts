// F05 §5.13 `exchange_rate`, §8.7, §9.5 (slice F05.8). Handlers: apps/api/src/exchange-rates.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const Currency = z.string().regex(/^[A-Z]{3}$/);
const Rate = z.string().regex(/^\d{1,10}(\.\d{1,10})?$/);

export const EXCHANGE_RATE_PROVIDERS = [
  'manual',
  'ecb',
  'nbp',
  'openexchangerates',
  'fixer',
  'integration',
] as const;

/** §5.1.6. */
export const ExchangeRateSettingsSchema = z.object({
  provider: z.enum(EXCHANGE_RATE_PROVIDERS),
  connection_id: z.string().nullable(),
  base_currency: Currency.nullable(),
  sync_schedule: z.enum(['off', 'hourly', 'daily']),
  sync_time_local: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),
  pairs: z.array(z.tuple([Currency, Currency])).max(50),
  derive_inverse: z.boolean(),
  derive_cross_via_base: z.boolean(),
});
export type ExchangeRateSettings = z.infer<typeof ExchangeRateSettingsSchema>;

export const ExchangeRateSchema = z.object({
  base_currency: z.string(),
  quote_currency: z.string(),
  rate: z.string(),
  source: z.enum(['manual', 'provider', 'derived']),
  provider: z.string().nullable(),
  effective_from: z.iso.datetime(),
  effective_on: z.string(),
  fetched_at: z.iso.datetime().nullable(),
  note: z.string().nullable(),
  /** More than 10 % from the previous rate of the pair (BR-F05-54). */
  anomaly: z.boolean(),
  created_at: z.iso.datetime(),
});
export type ExchangeRate = z.infer<typeof ExchangeRateSchema>;

export const exchangeRateSettingsGet = registry.define({
  name: 'exchange_rate_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the exchange-rate settings',
  summary: 'Provider, base currency, schedule and pairs of the automatic rate sync.',
  input: z.object({}),
  output: ExchangeRateSettingsSchema,
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/exchange-rate/settings' },
});

export const exchangeRateSettingsUpdate = registry.define({
  name: 'exchange_rate_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change the exchange-rate settings',
  summary:
    'Changes any subset of the settings. `ecb` and `nbp` need no credentials; the other providers need a connection.',
  input: ExchangeRateSettingsSchema.partial(),
  output: ExchangeRateSettingsSchema,
  permissions: ['settings:write'],
  http: { path: '/exchange-rate/settings' },
});

export const exchangeRateList = registry.define({
  name: 'exchange_rate.list',
  surface: 'admin',
  kind: 'get',
  title: 'List exchange rates',
  summary: 'Stored rates, newest first, optionally of one pair, one source or a date range.',
  input: z.object({
    base: Currency.optional(),
    quote: Currency.optional(),
    source: z.enum(['manual', 'provider', 'derived']).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    first: z.coerce.number().int().min(1).max(500).default(100),
  }),
  output: z.object({ items: z.array(ExchangeRateSchema) }),
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/exchange-rate' },
});

export const exchangeRateLatest = registry.define({
  name: 'exchange_rate.latest',
  surface: 'admin',
  kind: 'get',
  title: 'Look up exchange rates',
  summary:
    'The rate of each quote currency at an instant: stored, or derived as the inverse or through the base currency.',
  input: z.object({
    base: Currency,
    quotes: z.array(Currency).min(1).max(50),
    at: z.iso.datetime().optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        base: z.string(),
        quote: z.string(),
        rate: z.string(),
        effective_from: z.iso.datetime().nullable(),
        derived: z.boolean(),
      }),
    ),
  }),
  permissions: ['settings:read'],
  http: { method: 'POST', path: '/exchange-rate/latest' },
});

export const exchangeRateCreate = registry.define({
  name: 'exchange_rate.create',
  surface: 'admin',
  kind: 'create',
  title: 'Add a manual exchange rate',
  summary:
    'Adds a rate row. Rows are never edited: a correction is a new row with a later `effective_from`.',
  input: z.object({
    base: Currency,
    quote: Currency,
    rate: Rate,
    effective_from: z.iso.datetime().optional(),
    note: z.string().max(500).optional(),
  }),
  output: ExchangeRateSchema,
  permissions: ['settings:write'],
  http: { path: '/exchange-rate' },
});

export const exchangeRateDelete = registry.define({
  name: 'exchange_rate.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an exchange rate',
  summary: 'Removes the row of a pair at one `effective_from`.',
  input: z.object({ base: Currency, quote: Currency, effective_from: z.iso.datetime() }),
  output: z.object({ ok: z.boolean() }),
  permissions: ['settings:write'],
  http: { method: 'POST', path: '/exchange-rate/delete' },
  destructive: true,
});

export const exchangeRateSyncNow = registry.define({
  name: 'exchange_rate.sync_now',
  surface: 'admin',
  kind: 'action',
  title: 'Sync exchange rates now',
  summary:
    'Fetches the configured pairs from the provider and stores what is new. Running it twice for the same reference date stores nothing twice.',
  input: z.object({}),
  output: z.object({
    job_id: z.string(),
    inserted: z.number().int(),
    anomalies: z.number().int(),
  }),
  permissions: ['settings:write'],
  http: { path: '/exchange-rate/sync' },
});

const EVENT = {
  emitterModule: 'F05',
  subjectType: 'exchange_rate',
  requiredPermission: 'settings:read',
};

export const exchangeRateUpdated = eventRegistry.define({
  type: 'exchange_rate.updated',
  ...EVENT,
  description:
    'Rates were added by hand or by a sync. `anomalies` lists pairs that moved over 10 %.',
  data: z.object({
    pairs: z.array(
      z.object({
        base: z.string(),
        quote: z.string(),
        rate: z.string(),
        effective_from: z.iso.datetime(),
        source: z.string(),
      }),
    ),
    anomalies: z.array(z.object({ base: z.string(), quote: z.string() })),
  }),
  sample: {
    pairs: [
      {
        base: 'EUR',
        quote: 'PLN',
        rate: '4.3000000000',
        effective_from: '2026-12-01T00:00:00.000Z',
        source: 'manual',
      },
    ],
    anomalies: [],
  },
});
