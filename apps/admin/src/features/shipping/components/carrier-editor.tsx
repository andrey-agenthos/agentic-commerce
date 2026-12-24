import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  CARRIER_LABEL_FORMATS,
  CARRIER_LABEL_SIZES,
  carrierAccountDelete,
  carrierAccountSyncPickupPoints,
  carrierAccountTest,
  carrierAccountUpdate,
  type CarrierAccount,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useAccess } from '../../../shared/access';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  type StatusTone,
} from '../../../shared/ui';
import type { PickupSearch } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { carrierMessages as m } from '../lib/carrier-messages';
import { PickupPointPicker } from './pickup-point-picker';

type Props = { account: CarrierAccount };

type Values = {
  name: string;
  account_number: string;
  is_active: boolean;
  default_label_format: CarrierAccount['default_label_format'];
  default_label_size: CarrierAccount['default_label_size'];
  dim_divisor: string;
  tracking_poll_interval_minutes: string;
  services: Record<string, boolean>;
};

const HEALTH_TONE: Record<CarrierAccount['health_status'], StatusTone> = {
  unknown: 'neutral',
  ok: 'ok',
  degraded: 'warn',
  failing: 'bad',
};

const whole = (value: string, min: number, max: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

const toValues = (account: CarrierAccount): Values => ({
  name: account.name,
  account_number: account.account_number ?? '',
  is_active: account.is_active,
  default_label_format: account.default_label_format,
  default_label_size: account.default_label_size,
  dim_divisor: String(account.dim_divisor),
  tracking_poll_interval_minutes: String(account.tracking_poll_interval_minutes),
  services: Object.fromEntries(account.services.map((service) => [service.code, service.enabled])),
});

/** One carrier account (F17 §12.5): general, services, label defaults, health and test. */
export function CarrierEditor({ account }: Props) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAccess();
  const { client, base } = useEnvironment();
  const writable = can('shipping:carriers');
  const form = useForm<Values>({ defaultValues: toValues(account) });
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const listHref = `${base}/settings/shipping/carriers`;

  const refetch = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['carrier_account.get'] }),
      queryClient.invalidateQueries({ queryKey: ['carrier_account.list'] }),
    ]);
  const fail = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    const methods = first?.code === 'DEPENDENCY' ? first.details?.['methods'] : undefined;
    setProblem(
      Array.isArray(methods)
        ? t(m.detail.deleteBlocked, {
            methods: methods.map((item) => String((item as { name?: unknown }).name)).join(', '),
          })
        : error instanceof ApiRequestError
          ? error.message
          : String(error),
    );
  };

  const save = form.handleSubmit(async (values) => {
    setProblem(null);
    setNotice(null);
    const divisor = whole(values.dim_divisor, 1000, 10000);
    const poll = whole(values.tracking_poll_interval_minutes, 15, 1440);
    if (divisor === null) form.setError('dim_divisor', { message: t(m.detail.invalidNumber) });
    if (poll === null) {
      form.setError('tracking_poll_interval_minutes', { message: t(m.detail.invalidNumber) });
    }
    if (divisor === null || poll === null) return;
    try {
      await callOperation(client, carrierAccountUpdate, {
        id: account.id,
        expected_version: account.version,
        name: values.name.trim(),
        account_number: values.account_number.trim() === '' ? null : values.account_number.trim(),
        is_active: values.is_active,
        default_label_format: values.default_label_format,
        default_label_size: values.default_label_size,
        dim_divisor: divisor,
        tracking_poll_interval_minutes: poll,
        services: account.services
          .filter((service) => values.services[service.code] !== service.enabled)
          .map((service) => ({
            code: service.code,
            enabled: values.services[service.code] ?? service.enabled,
          })),
      });
      setNotice(t(m.detail.saved));
      await refetch();
    } catch (error) {
      fail(error);
    }
  });

  const test = async () => {
    setProblem(null);
    setNotice(null);
    try {
      const result = await callOperation(client, carrierAccountTest, { id: account.id });
      if (result.ok) setNotice(t(m.detail.testOk, { latency: result.latency_ms }));
      else setProblem(t(m.detail.testFailed, { message: result.error?.message ?? '' }));
      await refetch();
    } catch (error) {
      fail(error);
    }
  };

  const refresh = async () => {
    setProblem(null);
    try {
      await callOperation(client, carrierAccountUpdate, { id: account.id, refresh: true });
      await refetch();
    } catch (error) {
      fail(error);
    }
  };

  const sync = async () => {
    setProblem(null);
    setNotice(null);
    try {
      const result = await callOperation(client, carrierAccountSyncPickupPoints, {
        id: account.id,
      });
      setNotice(
        t(m.pickup.synced, {
          upserted: result.upserted,
          removed: result.removed,
          countries: result.countries.join(', '),
        }),
      );
    } catch (error) {
      fail(error);
    }
  };
  const provider = account.pickup_point_provider;

  const remove = async () => {
    setProblem(null);
    try {
      await callOperation(client, carrierAccountDelete, { id: account.id });
      await queryClient.invalidateQueries({ queryKey: ['carrier_account.list'] });
      void router.navigate({ href: listHref });
    } catch (error) {
      fail(error);
    }
  };

  const field = (label: string, input: ReactNode, error?: string) => (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {input}
      {error ? <span className="text-bad-fg text-xs">{error}</span> : null}
    </label>
  );
  const errors = form.formState.errors;

  return (
    <>
      <PageHeader
        title={account.name}
        actions={
          <>
            <Button
              onClick={() => {
                void test();
              }}
              disabled={!writable}
            >
              {t(m.detail.test)}
            </Button>
            <Button
              onClick={() => {
                setDeleting(true);
              }}
              disabled={!can('shipping:carriers')}
            >
              {t(m.detail.delete)}
            </Button>
            <Button
              variant="primary"
              disabled={!writable || form.formState.isSubmitting}
              onClick={() => {
                void save();
              }}
            >
              {t(m.detail.save)}
            </Button>
          </>
        }
      >
        <StatusBadge tone={HEALTH_TONE[account.health_status]}>
          {t(m.health[account.health_status])}
        </StatusBadge>
        <StatusBadge tone={account.mode === 'test' ? 'warn' : 'neutral'}>
          {t(m.modes[account.mode])}
        </StatusBadge>
      </PageHeader>
      <div className="flex max-w-4xl flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-ok-fg text-sm">
            {notice}
          </p>
        ) : null}
        <section className="surface-card flex flex-col gap-3 p-5">
          <h2 className="text-sm font-semibold">{t(m.detail.general)}</h2>
          <div className="grid grid-cols-2 gap-4">
            {field(t(m.detail.name), <Input {...form.register('name', { required: true })} />)}
            {field(t(m.detail.accountNumber), <Input {...form.register('account_number')} />)}
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Controller
              control={form.control}
              name="is_active"
              render={({ field: input }) => (
                <Switch
                  checked={input.value}
                  onCheckedChange={input.onChange}
                  aria-label={t(m.detail.active)}
                />
              )}
            />
            <span>{t(m.detail.active)}</span>
          </div>
        </section>
        <section className="surface-card flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t(m.detail.services)}</h2>
            <Button
              disabled={!writable}
              onClick={() => {
                void refresh();
              }}
            >
              {t(m.detail.refresh)}
            </Button>
          </div>
          <table className="w-full text-sm">
            <thead className="text-muted-fg text-left text-xs">
              <tr>
                <th className="py-1">{t(m.detail.serviceName)}</th>
                <th>{t(m.detail.serviceType)}</th>
                <th>{t(m.detail.serviceCod)}</th>
                <th>{t(m.detail.serviceReturn)}</th>
                <th>{t(m.detail.serviceEnabled)}</th>
              </tr>
            </thead>
            <tbody>
              {account.services.map((service) => (
                <tr key={service.code} className="border-border border-t">
                  <td className="py-2">
                    <div>{service.name}</div>
                    <div className="text-muted-fg num text-xs">{service.code}</div>
                  </td>
                  <td>
                    {t(
                      service.fulfillment_type === 'pickup_point'
                        ? m.detail.typePickup
                        : m.detail.typeAddress,
                    )}
                  </td>
                  <td>{t(service.supports_cod ? m.detail.yes : m.detail.no)}</td>
                  <td>{t(service.supports_return ? m.detail.yes : m.detail.no)}</td>
                  <td>
                    <Controller
                      control={form.control}
                      name={`services.${service.code}`}
                      render={({ field: input }) => (
                        <Switch
                          checked={input.value}
                          onCheckedChange={input.onChange}
                          aria-label={`${t(m.detail.serviceEnabled)} ${service.name}`}
                        />
                      )}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="surface-card flex flex-col gap-3 p-5">
          <h2 className="text-sm font-semibold">{t(m.detail.labels)}</h2>
          <div className="grid grid-cols-2 gap-4">
            {field(
              t(m.detail.labelFormat),
              <Controller
                control={form.control}
                name="default_label_format"
                render={({ field: input }) => (
                  <Select
                    value={input.value}
                    onValueChange={input.onChange}
                    aria-label={t(m.detail.labelFormat)}
                    options={CARRIER_LABEL_FORMATS.filter((value) =>
                      account.capabilities.label_formats.includes(value),
                    ).map((value) => ({ value, label: value.toUpperCase() }))}
                  />
                )}
              />,
            )}
            {field(
              t(m.detail.labelSize),
              <Controller
                control={form.control}
                name="default_label_size"
                render={({ field: input }) => (
                  <Select
                    value={input.value}
                    onValueChange={input.onChange}
                    aria-label={t(m.detail.labelSize)}
                    options={CARRIER_LABEL_SIZES.map((value) => ({
                      value,
                      label: value.toUpperCase(),
                    }))}
                  />
                )}
              />,
            )}
            {field(
              t(m.detail.dimDivisor),
              <Input inputMode="numeric" {...form.register('dim_divisor')} />,
              errors.dim_divisor?.message,
            )}
            {field(
              t(m.detail.pollInterval),
              <Input inputMode="numeric" {...form.register('tracking_poll_interval_minutes')} />,
              errors.tracking_poll_interval_minutes?.message,
            )}
          </div>
        </section>
        <section className="surface-card flex flex-col gap-2 p-5">
          <h2 className="text-sm font-semibold">{t(m.pickup.section)}</h2>
          {provider === null ? (
            <p className="text-muted-fg text-sm">{t(m.pickup.noPoints)}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {account.capabilities.pickup_points_sync ? (
                <Button
                  disabled={!writable}
                  onClick={() => {
                    void sync();
                  }}
                >
                  {t(m.pickup.sync)}
                </Button>
              ) : (
                <p className="text-muted-fg text-sm">{t(m.pickup.noSync)}</p>
              )}
              <Button
                onClick={() => {
                  setBrowsing(true);
                }}
              >
                {t(m.pickup.browse)}
              </Button>
            </div>
          )}
        </section>
        <section className="surface-card flex flex-col gap-2 p-5">
          <h2 className="text-sm font-semibold">{t(m.detail.health)}</h2>
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-muted-fg text-xs">{t(m.detail.lastCheck)}</dt>
              <dd>
                {account.last_health_check_at
                  ? format.relative(account.last_health_check_at)
                  : t(m.detail.never)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-fg text-xs">{t(m.detail.lastError)}</dt>
              <dd>{account.last_error ?? ''}</dd>
            </div>
          </dl>
        </section>
      </div>
      {provider !== null && browsing ? (
        <Dialog
          open={browsing}
          onOpenChange={setBrowsing}
          title={t(m.pickup.dialogTitle)}
          variant="large"
        >
          <PickupPointPicker provider={provider as PickupSearch['provider']} />
        </Dialog>
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.delete)}
        destructive
        onConfirm={() => {
          void remove();
        }}
      />
    </>
  );
}
