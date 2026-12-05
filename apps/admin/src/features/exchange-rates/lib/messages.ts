import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `exchange_rates.${key}`, source });

export const exchangeRateMessages = {
  title: m('title', 'Exchange rates'),
  failed: m('failed', 'Something went wrong. Try again.'),
  readOnly: m('read_only', 'You can view exchange rates but not change them.'),
  settings: {
    heading: m('settings.heading', 'Rate source'),
    provider: m('settings.provider', 'Provider'),
    baseCurrency: m('settings.base', 'Base currency'),
    schedule: m('settings.schedule', 'Sync schedule'),
    time: m('settings.time', 'Sync time (store time, HH:MM)'),
    pairs: m('settings.pairs', 'Currency pairs (BASE/QUOTE, comma separated)'),
    deriveInverse: m('settings.derive_inverse', 'Derive inverse rates'),
    deriveCross: m('settings.derive_cross', 'Derive cross rates through the base currency'),
    save: m('settings.save', 'Save settings'),
    saved: m('settings.saved', 'Saved'),
    invalidPairs: m('settings.invalid_pairs', 'Pairs must look like EUR/PLN.'),
  },
  providers: {
    manual: m('provider.manual', 'Manual'),
    ecb: m('provider.ecb', 'European Central Bank'),
    nbp: m('provider.nbp', 'National Bank of Poland'),
    fixer: m('provider.fixer', 'Fixer'),
    openexchangerates: m('provider.openexchangerates', 'Open Exchange Rates'),
    integration: m('provider.integration', 'Integration'),
  },
  schedules: {
    off: m('schedule.off', 'Off'),
    hourly: m('schedule.hourly', 'Hourly'),
    daily: m('schedule.daily', 'Daily'),
  },
  rates: {
    heading: m('rates.heading', 'Rates'),
    empty: m('rates.empty', 'No rates yet.'),
    pair: m('rates.pair', 'Pair'),
    rate: m('rates.rate', 'Rate'),
    source: m('rates.source', 'Source'),
    date: m('rates.date', 'Effective on'),
    note: m('rates.note', 'Note'),
    anomaly: m('rates.anomaly', 'Jump over 10%'),
    sources: {
      manual: m('rates.source.manual', 'Manual'),
      provider: m('rates.source.provider', 'Provider'),
      derived: m('rates.source.derived', 'Derived'),
    },
  },
  actions: {
    add: m('action.add', 'Add manual rate'),
    sync: m('action.sync', 'Sync now'),
    delete: m('action.delete', 'Delete'),
    save: m('action.save', 'Save'),
  },
  synced: m('synced', '{inserted} new rates, {anomalies} flagged'),
  form: {
    title: m('form.title', 'Add manual rate'),
    base: m('form.base', 'Base currency'),
    quote: m('form.quote', 'Quote currency'),
    rate: m('form.rate', 'Rate'),
    note: m('form.note', 'Note'),
  },
  remove: {
    title: m('remove.title', 'Delete {pair}?'),
    body: m('remove.body', 'The rate is removed from the history. Orders keep the rate they used.'),
  },
};
