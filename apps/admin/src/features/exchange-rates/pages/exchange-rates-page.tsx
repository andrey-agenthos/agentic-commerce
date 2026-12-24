import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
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
import { CurrencySelect, TimeSelect } from '../../../shared/inputs';
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import {
  SettingsField,
  SettingsForm,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from '../../../shared/settings';
import {
  Button,
  ConfirmDialog,
  EmptyPanel,
  PageHeader,
  Select,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { exchangeRateSettingsQuery, exchangeRatesQuery } from '../api/queries';
import { ManualRateDialog } from '../components/manual-rate-dialog';
import { PairsField, pairLabel } from '../components/pairs-field';
import { exchangeRateMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/exchange-rates');
const PROVIDERS = ['manual', 'ecb', 'nbp', 'fixer', 'openexchangerates', 'integration'] as const;
const SCHEDULES = ['off', 'hourly', 'daily'] as const;

const valuesOf = (settings: ExchangeRateSettings) => ({
  provider: settings.provider,
  base_currency: settings.base_currency ?? '',
  sync_schedule: settings.sync_schedule,
  sync_time_local: settings.sync_time_local ?? '',
  pairs: settings.pairs,
  derive_inverse: settings.derive_inverse,
  derive_cross_via_base: settings.derive_cross_via_base,
});

/** F05 §12.9 Exchange rates: rate source settings, the rate history, manual rates and sync. */
export function ExchangeRatesPage() {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { tab } = route.useSearch();
  const navigate = route.useNavigate();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(exchangeRateSettingsQuery(api, environmentId));
  const { data: rates } = useSuspenseQuery(exchangeRatesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'settings:write');

  const [form, setForm] = useState(() => valuesOf(settings));
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ExchangeRate | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(valuesOf(settings));
  const set = (patch: Partial<typeof form>) => {
    setForm((current) => ({ ...current, ...patch }));
  };

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: exchangeRatesQuery(api, environmentId).queryKey });
  const failure = (error: unknown) => {
    setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
  };

  const save = useMutation({
    mutationFn: () =>
      callOperation(client, exchangeRateSettingsUpdate, {
        ...form,
        base_currency: form.base_currency === '' ? null : form.base_currency,
        sync_time_local: form.sync_time_local === '' ? null : form.sync_time_local,
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(exchangeRateSettingsQuery(api, environmentId).queryKey, saved);
      setForm(valuesOf(saved));
      show({ message: t(m.settings.saved) });
    },
    onError: failure,
  });
  const sync = useMutation({
    mutationFn: () => callOperation(client, exchangeRateSyncNow, {}),
    onSuccess: async (result) => {
      setNotice(t(m.synced, { inserted: result.inserted, anomalies: result.anomalies }));
      await refresh();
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

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite && tab === 'rates' ? (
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
                  setAdding(true);
                }}
              >
                {t(m.actions.add)}
              </Button>
            </>
          ) : null
        }
      >
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setProblem(null);
            void navigate({ search: { tab: value === 'settings' ? 'settings' : 'rates' } });
          }}
        >
          <TabsList aria-label={t(m.title)}>
            <TabsTrigger value="rates">{t(m.tabs.rates)}</TabsTrigger>
            <TabsTrigger value="settings">{t(m.tabs.settings)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {tab === 'settings' ? (
        <div className="bg-canvas min-h-0 flex-1 overflow-y-auto">
          <SettingsForm
            dirty={dirty}
            saving={save.isPending}
            writable={canWrite}
            error={problem}
            onSubmit={() => {
              setProblem(null);
              save.mutate();
            }}
            onDiscard={() => {
              setForm(valuesOf(settings));
              setProblem(null);
            }}
          >
            <SettingsSection title={t(m.settings.heading)} description={t(m.settings.headingHelp)}>
              <SettingsRow columns={2}>
                <SettingsField
                  id="xr-provider"
                  label={t(m.settings.provider)}
                  help={t(m.settings.providerHelp)}
                >
                  {(control) => (
                    <Select
                      {...control}
                      value={form.provider}
                      disabled={!canWrite}
                      onValueChange={(next) => {
                        set({ provider: next as typeof form.provider });
                      }}
                      options={PROVIDERS.map((provider) => ({
                        value: provider,
                        label: t(m.providers[provider]),
                      }))}
                    />
                  )}
                </SettingsField>
                <SettingsField
                  id="xr-base"
                  label={t(m.settings.baseCurrency)}
                  help={t(m.settings.baseHelp)}
                >
                  {(control) => (
                    <CurrencySelect
                      {...control}
                      api={client}
                      label={t(m.settings.baseCurrency)}
                      value={form.base_currency}
                      disabled={!canWrite}
                      onChange={(next) => {
                        set({ base_currency: next });
                      }}
                    />
                  )}
                </SettingsField>
              </SettingsRow>
            </SettingsSection>
            {form.provider === 'manual' ? null : (
              <SettingsSection
                title={t(m.settings.syncHeading)}
                description={t(m.settings.syncHelp)}
              >
                <SettingsRow columns={2}>
                  <SettingsField id="xr-schedule" label={t(m.settings.schedule)}>
                    {(control) => (
                      <Select
                        {...control}
                        value={form.sync_schedule}
                        disabled={!canWrite}
                        onValueChange={(next) => {
                          set({ sync_schedule: next as typeof form.sync_schedule });
                        }}
                        options={SCHEDULES.map((schedule) => ({
                          value: schedule,
                          label: t(m.schedules[schedule]),
                        }))}
                      />
                    )}
                  </SettingsField>
                  {form.sync_schedule === 'daily' ? (
                    <SettingsField
                      id="xr-time"
                      label={t(m.settings.time)}
                      help={t(m.settings.timeHelp)}
                    >
                      {(control) => (
                        <TimeSelect
                          {...control}
                          noneLabel={t(m.settings.noTime)}
                          value={form.sync_time_local}
                          disabled={!canWrite}
                          onValueChange={(next) => {
                            set({ sync_time_local: next });
                          }}
                        />
                      )}
                    </SettingsField>
                  ) : null}
                </SettingsRow>
                <SettingsRow>
                  <PairsField
                    client={client}
                    pairs={form.pairs}
                    disabled={!canWrite}
                    onChange={(pairs) => {
                      set({ pairs });
                    }}
                  />
                </SettingsRow>
              </SettingsSection>
            )}
            <SettingsSection title={t(m.settings.derived)} description={t(m.settings.derivedHelp)}>
              <SettingsRow>
                <SettingsSwitch
                  id="xr-inverse"
                  label={t(m.settings.deriveInverse)}
                  help={t(m.settings.inverseHelp)}
                  checked={form.derive_inverse}
                  disabled={!canWrite}
                  onCheckedChange={(checked) => {
                    set({ derive_inverse: checked });
                  }}
                />
              </SettingsRow>
              <SettingsRow>
                <SettingsSwitch
                  id="xr-cross"
                  label={t(m.settings.deriveCross)}
                  help={t(m.settings.crossHelp)}
                  checked={form.derive_cross_via_base}
                  disabled={!canWrite}
                  onCheckedChange={(checked) => {
                    set({ derive_cross_via_base: checked });
                  }}
                />
              </SettingsRow>
            </SettingsSection>
          </SettingsForm>
        </div>
      ) : (
        <>
          <DataTableBar>
            <p>{t(m.rates.headingHelp)}</p>
          </DataTableBar>
          {notice ? (
            <DataTableBar>
              <p role="status" className="text-ok-fg">
                {notice}
              </p>
            </DataTableBar>
          ) : null}
          {problem && !adding ? (
            <DataTableBar>
              <p role="alert" className="text-bad-fg">
                {problem}
              </p>
            </DataTableBar>
          ) : null}
          <DataTable
            label={t(m.rates.heading)}
            count={rates.items.length}
            empty={<EmptyPanel title={t(m.rates.empty)} body={t(m.rates.emptyHelp)} />}
          >
            <thead>
              <tr>
                <th>{t(m.rates.pair)}</th>
                <th>{t(m.rates.rate)}</th>
                <th>{t(m.rates.source)}</th>
                <th>{t(m.rates.date)}</th>
                <th>{t(m.rates.note)}</th>
                {canWrite ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {rates.items.map((row) => (
                <tr key={`${row.base_currency}${row.quote_currency}${row.effective_from}`}>
                  <td className="num whitespace-nowrap">
                    {pairLabel(row.base_currency, row.quote_currency)}
                  </td>
                  <td className="num">
                    <span className="flex flex-wrap items-center gap-2">
                      {row.rate}
                      {row.anomaly ? (
                        <StatusBadge tone="warn">{t(m.rates.anomaly)}</StatusBadge>
                      ) : null}
                    </span>
                  </td>
                  <td>{t(m.rates.sources[row.source])}</td>
                  <td className="num whitespace-nowrap">{row.effective_on}</td>
                  <td>{row.note ?? ''}</td>
                  {canWrite ? (
                    <td className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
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
          </DataTable>
        </>
      )}
      {adding ? (
        <ManualRateDialog
          client={client}
          timeZone={dashboard.store_settings.timezone}
          onClose={() => {
            setAdding(false);
          }}
          onSaved={refresh}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        title={t(m.remove.title, {
          pair: removing ? pairLabel(removing.base_currency, removing.quote_currency) : '',
        })}
        body={t(m.remove.body)}
        confirmLabel={t(m.actions.delete)}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate(removing);
        }}
      />
    </DataTablePage>
  );
}
