import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  exchangeRateCreate,
  exchangeRateDelete,
  exchangeRateSettingsUpdate,
  exchangeRateSyncNow,
  type ExchangeRate,
  type ExchangeRateSettings,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  PageHeader,
  StatusBadge,
  inputClass,
} from '../../../shared/ui';
import { exchangeRateSettingsQuery, exchangeRatesQuery } from '../api/queries';
import { exchangeRateMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const PROVIDERS = ['manual', 'ecb', 'nbp', 'fixer', 'openexchangerates', 'integration'] as const;
const SCHEDULES = ['off', 'hourly', 'daily'] as const;

const pairLabel = (base: string, quote: string) => [base, quote].join('/');

const parsePairs = (text: string): [string, string][] | null => {
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const pairs: [string, string][] = [];
  for (const part of parts) {
    const match = /^([A-Za-z]{3})\/([A-Za-z]{3})$/.exec(part);
    if (!match) return null;
    pairs.push([(match[1] ?? '').toUpperCase(), (match[2] ?? '').toUpperCase()]);
  }
  return pairs;
};

/** F05 §12.9 Exchange rates: rate source settings, the rate history, manual rates and sync. */
export function ExchangeRatesPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(exchangeRateSettingsQuery(api, environmentId));
  const { data: rates } = useSuspenseQuery(exchangeRatesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'settings:write');

  const [form, setForm] = useState(() => ({
    provider: settings.provider,
    base_currency: settings.base_currency ?? '',
    sync_schedule: settings.sync_schedule,
    sync_time_local: settings.sync_time_local ?? '',
    pairs: settings.pairs.map(([base, quote]) => `${base}/${quote}`).join(', '),
    derive_inverse: settings.derive_inverse,
    derive_cross_via_base: settings.derive_cross_via_base,
  }));
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [manual, setManual] = useState({ base: '', quote: '', rate: '', note: '' });
  const [removing, setRemoving] = useState<ExchangeRate | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: exchangeRatesQuery(api, environmentId).queryKey });
  const failure = (error: unknown) => {
    setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
  };

  const save = useMutation({
    mutationFn: () => {
      const pairs = parsePairs(form.pairs);
      if (pairs === null) throw new Error('pairs');
      const patch: Partial<ExchangeRateSettings> = {
        provider: form.provider,
        base_currency: form.base_currency.trim() === '' ? null : form.base_currency.trim(),
        sync_schedule: form.sync_schedule,
        sync_time_local: form.sync_time_local.trim() === '' ? null : form.sync_time_local.trim(),
        pairs,
        derive_inverse: form.derive_inverse,
        derive_cross_via_base: form.derive_cross_via_base,
      };
      return callOperation(client, exchangeRateSettingsUpdate, patch);
    },
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({
        queryKey: exchangeRateSettingsQuery(api, environmentId).queryKey,
      });
    },
    onError: (error) => {
      setSaved(false);
      if (error instanceof Error && error.message === 'pairs')
        setProblem(t(m.settings.invalidPairs));
      else failure(error);
    },
  });
  const sync = useMutation({
    mutationFn: () => callOperation(client, exchangeRateSyncNow, {}),
    onSuccess: async (result) => {
      setNotice(t(m.synced, { inserted: result.inserted, anomalies: result.anomalies }));
      await refresh();
    },
    onError: failure,
  });
  const create = useMutation({
    mutationFn: () =>
      callOperation(client, exchangeRateCreate, {
        base: manual.base.trim().toUpperCase(),
        quote: manual.quote.trim().toUpperCase(),
        rate: manual.rate.trim(),
        ...(manual.note.trim() === '' ? {} : { note: manual.note.trim() }),
      }),
    onSuccess: async () => {
      await refresh();
      setAdding(false);
    },
    onError: failure,
  });
  const remove = useMutation({
    mutationFn: (row: ExchangeRate) =>
      callOperation(client, exchangeRateDelete, {
        base: row.base_currency,
        quote: row.quote_currency,
        effective_from: row.effective_from,
      }),
    onSuccess: async () => {
      await refresh();
      setRemoving(null);
    },
    onError: failure,
  });

  const field = (id: string, label: typeof m.settings.provider, control: React.ReactNode) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t(label)}
      </label>
      {control}
    </div>
  );
  const text = (id: string, value: string, set: (next: string) => void, disabled = !canWrite) => (
    <input
      id={id}
      className={inputClass}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        setSaved(false);
        set(event.target.value);
      }}
    />
  );

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <>
              <Button
                disabled={sync.isPending}
                onClick={() => {
                  setProblem(null);
                  setNotice(null);
                  sync.mutate();
                }}
              >
                {t(m.actions.sync)}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setProblem(null);
                  setManual({ base: '', quote: '', rate: '', note: '' });
                  setAdding(true);
                }}
              >
                {t(m.actions.add)}
              </Button>
            </>
          ) : null
        }
      />
      {problem && !adding ? (
        <p role="alert" className="text-bad-fg px-6 pt-4 text-sm">
          {problem}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="px-6 pt-4 text-sm">
          {notice}
        </p>
      ) : null}
      <section className="flex max-w-2xl flex-col gap-3 p-6">
        <h2 className="text-base font-semibold">{t(m.settings.heading)}</h2>
        {field(
          'xr-provider',
          m.settings.provider,
          <select
            id="xr-provider"
            className={inputClass}
            value={form.provider}
            disabled={!canWrite}
            onChange={(event) => {
              setSaved(false);
              setForm({ ...form, provider: event.target.value as typeof form.provider });
            }}
          >
            {PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {t(m.providers[provider])}
              </option>
            ))}
          </select>,
        )}
        {field(
          'xr-base',
          m.settings.baseCurrency,
          text('xr-base', form.base_currency, (next) => {
            setForm({ ...form, base_currency: next.toUpperCase() });
          }),
        )}
        {field(
          'xr-schedule',
          m.settings.schedule,
          <select
            id="xr-schedule"
            className={inputClass}
            value={form.sync_schedule}
            disabled={!canWrite}
            onChange={(event) => {
              setSaved(false);
              setForm({ ...form, sync_schedule: event.target.value as typeof form.sync_schedule });
            }}
          >
            {SCHEDULES.map((schedule) => (
              <option key={schedule} value={schedule}>
                {t(m.schedules[schedule])}
              </option>
            ))}
          </select>,
        )}
        {field(
          'xr-time',
          m.settings.time,
          text('xr-time', form.sync_time_local, (next) => {
            setForm({ ...form, sync_time_local: next });
          }),
        )}
        {field(
          'xr-pairs',
          m.settings.pairs,
          text('xr-pairs', form.pairs, (next) => {
            setForm({ ...form, pairs: next });
          }),
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.derive_inverse}
            disabled={!canWrite}
            onChange={(event) => {
              setSaved(false);
              setForm({ ...form, derive_inverse: event.target.checked });
            }}
          />
          {t(m.settings.deriveInverse)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.derive_cross_via_base}
            disabled={!canWrite}
            onChange={(event) => {
              setSaved(false);
              setForm({ ...form, derive_cross_via_base: event.target.checked });
            }}
          />
          {t(m.settings.deriveCross)}
        </label>
        {canWrite ? (
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              disabled={save.isPending}
              onClick={() => {
                setProblem(null);
                save.mutate();
              }}
            >
              {t(m.settings.save)}
            </Button>
            {saved ? <span role="status">{t(m.settings.saved)}</span> : null}
          </div>
        ) : (
          <p className="text-muted-fg text-sm">{t(m.readOnly)}</p>
        )}
      </section>
      <section className="p-6">
        <h2 className="mb-2 text-base font-semibold">{t(m.rates.heading)}</h2>
        {rates.items.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.rates.empty)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th scope="col">{t(m.rates.pair)}</th>
                <th scope="col">{t(m.rates.rate)}</th>
                <th scope="col">{t(m.rates.source)}</th>
                <th scope="col">{t(m.rates.date)}</th>
                <th scope="col">{t(m.rates.note)}</th>
                {canWrite ? <th scope="col" /> : null}
              </tr>
            </thead>
            <tbody>
              {rates.items.map((row) => (
                <tr
                  key={`${row.base_currency}${row.quote_currency}${row.effective_from}`}
                  className="border-border border-t"
                >
                  <td className="num py-2">{pairLabel(row.base_currency, row.quote_currency)}</td>
                  <td className="num">
                    {row.rate}
                    {row.anomaly ? (
                      <StatusBadge tone="warn">{t(m.rates.anomaly)}</StatusBadge>
                    ) : null}
                  </td>
                  <td>{t(m.rates.sources[row.source])}</td>
                  <td className="num">{row.effective_on}</td>
                  <td>{row.note ?? ''}</td>
                  {canWrite ? (
                    <td>
                      <Button
                        onClick={() => {
                          setProblem(null);
                          setRemoving(row);
                        }}
                      >
                        {t(m.actions.delete)}
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t(m.form.title)}
        footer={
          <Button
            variant="primary"
            disabled={
              create.isPending ||
              manual.base.trim() === '' ||
              manual.quote.trim() === '' ||
              manual.rate.trim() === ''
            }
            onClick={() => {
              setProblem(null);
              create.mutate();
            }}
          >
            {t(m.actions.save)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {field(
            'xr-new-base',
            m.form.base,
            text(
              'xr-new-base',
              manual.base,
              (next) => {
                setManual({ ...manual, base: next });
              },
              false,
            ),
          )}
          {field(
            'xr-new-quote',
            m.form.quote,
            text(
              'xr-new-quote',
              manual.quote,
              (next) => {
                setManual({ ...manual, quote: next });
              },
              false,
            ),
          )}
          {field(
            'xr-new-rate',
            m.form.rate,
            text(
              'xr-new-rate',
              manual.rate,
              (next) => {
                setManual({ ...manual, rate: next });
              },
              false,
            ),
          )}
          {field(
            'xr-new-note',
            m.form.note,
            text(
              'xr-new-note',
              manual.note,
              (next) => {
                setManual({ ...manual, note: next });
              },
              false,
            ),
          )}
          {problem ? (
            <p role="alert" className="text-bad-fg text-xs">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        title={t(m.remove.title, {
          pair: removing ? `${removing.base_currency}/${removing.quote_currency}` : '',
        })}
        body={t(m.remove.body)}
        confirmLabel={t(m.actions.delete)}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate(removing);
        }}
      />
    </>
  );
}
