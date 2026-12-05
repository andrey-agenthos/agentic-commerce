import { ApiRequestError, callOperation } from '@commerce/api-client';
import { channelTaxConfigUpdate, type ChannelTaxConfig } from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, inputClass } from '../../../shared/ui';
import { channelTaxConfigQuery, taxAppsQuery } from '../api/queries';
import { taxMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Props = { channelId: string; canWrite: boolean };
type Form = Pick<
  ChannelTaxConfig,
  | 'charge_taxes'
  | 'prices_entered_with_tax'
  | 'display_gross_prices'
  | 'gross_price_basis'
  | 'strategy'
>;
type Config = ChannelTaxConfig & {
  effective_by_country: {
    country: string;
    standard_rate: string | null;
    has_exception: boolean;
    display_gross_prices: boolean;
  }[];
};

/** F12 §12.4: the Taxes tab of a channel. */
export function ChannelTaxesTab({ channelId, canWrite }: Props) {
  const router = useRouter();
  const { api } = router.options.context;
  const { environmentId } = storeRoute.useRouteContext();
  const { data: config } = useSuspenseQuery(channelTaxConfigQuery(api, environmentId, channelId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: apps } = useSuspenseQuery(taxAppsQuery(api, environmentId));
  const writable = canWrite && can(dashboard.permissions, 'taxes:write');
  // The form restarts from the saved row after every save (the version is part of the key).
  return (
    <ChannelTaxesForm
      key={config.version}
      channelId={channelId}
      config={config}
      appsAvailable={apps.items.length > 0}
      writable={writable}
    />
  );
}

type FormProps = {
  channelId: string;
  config: Config;
  appsAvailable: boolean;
  writable: boolean;
};

function ChannelTaxesForm({ channelId, config, appsAvailable, writable }: FormProps) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...api, environmentId };
  const [form, setForm] = useState<Form>({
    charge_taxes: config.charge_taxes,
    prices_entered_with_tax: config.prices_entered_with_tax,
    display_gross_prices: config.display_gross_prices,
    gross_price_basis: config.gross_price_basis,
    strategy: config.strategy,
  });
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (conversion: 'keep_amounts' | 'convert_at_default_country_rate' | null) =>
      callOperation(client, channelTaxConfigUpdate, {
        channel_id: channelId,
        ...form,
        ...(conversion === null ? {} : { price_conversion: conversion }),
        expected_version: config.version,
      }),
    onSuccess: async () => {
      setAsking(false);
      setProblem(null);
      await queryClient.invalidateQueries({
        queryKey: channelTaxConfigQuery(api, environmentId, channelId).queryKey,
      });
    },
    onError: (error) => {
      if (
        error instanceof ApiRequestError &&
        error.body?.errors.some((item) => item.code === 'PRICE_CONVERSION_REQUIRED') === true
      ) {
        setAsking(true);
        return;
      }
      setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
    },
  });

  const toggle = (key: 'charge_taxes' | 'prices_entered_with_tax' | 'display_gross_prices') => (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox
        checked={form[key]}
        disabled={!writable}
        onCheckedChange={(checked) => {
          setForm((current) => ({ ...current, [key]: checked }));
        }}
      />
      {t(
        key === 'charge_taxes'
          ? m.channel.chargeTaxes
          : key === 'prices_entered_with_tax'
            ? m.channel.pricesWithTax
            : m.channel.displayGross,
      )}
    </label>
  );

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      {writable ? null : <p className="text-muted-fg text-sm">{t(m.channel.readOnly)}</p>}
      <section className="flex flex-col gap-3">
        {toggle('charge_taxes')}
        {toggle('prices_entered_with_tax')}
        {toggle('display_gross_prices')}
        <label className="flex items-center gap-2 text-sm">
          {t(m.channel.basis)}
          <select
            className={inputClass}
            disabled={!writable || !form.prices_entered_with_tax}
            value={form.gross_price_basis}
            onChange={(event) => {
              setForm((current) => ({
                ...current,
                gross_price_basis: event.target.value as Form['gross_price_basis'],
              }));
            }}
          >
            <option value="stable_gross">{t(m.channel.basisGross)}</option>
            <option value="stable_net">{t(m.channel.basisNet)}</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t(m.channel.strategy)}
          <select
            className={inputClass}
            disabled={!writable}
            value={form.strategy}
            onChange={(event) => {
              setForm((current) => ({
                ...current,
                strategy: event.target.value as Form['strategy'],
              }));
            }}
          >
            <option value="flat_rates">{t(m.channel.flatRates)}</option>
            <option value="tax_app" disabled={!appsAvailable}>
              {appsAvailable ? t(m.channel.taxApp) : t(m.channel.noApps)}
            </option>
          </select>
        </label>
      </section>

      {asking ? (
        <section
          role="alertdialog"
          aria-label={t(m.channel.conversionTitle)}
          className="border-border rounded border p-4"
        >
          <h3 className="text-sm font-medium">{t(m.channel.conversionTitle)}</h3>
          <p className="text-muted-fg mt-1 text-sm">{t(m.channel.conversionBody)}</p>
          <div className="mt-3 flex gap-2">
            <Button
              variant="primary"
              disabled={save.isPending}
              onClick={() => {
                save.mutate('convert_at_default_country_rate');
              }}
            >
              {t(m.channel.convert)}
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                save.mutate('keep_amounts');
              }}
            >
              {t(m.channel.keepAmounts)}
            </Button>
            <Button
              onClick={() => {
                setAsking(false);
              }}
            >
              {t(m.channel.cancel)}
            </Button>
          </div>
        </section>
      ) : null}
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
      {writable ? (
        <div>
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              save.mutate(null);
            }}
          >
            {t(m.channel.save)}
          </Button>
        </div>
      ) : null}

      <section>
        <h3 className="mb-2 text-sm font-medium">{t(m.channel.effective)}</h3>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.channel.country)}</th>
              <th className="py-1 font-normal">{t(m.channel.standardRate)}</th>
              <th className="py-1 font-normal">{t(m.channel.exception)}</th>
            </tr>
          </thead>
          <tbody>
            {config.effective_by_country.map((row) => (
              <tr key={row.country} className="border-border border-t">
                <td className="num py-1.5">{row.country}</td>
                <td className="num py-1.5">
                  {row.standard_rate === null ? t(m.channel.noRate) : `${row.standard_rate} %`}
                </td>
                <td className="py-1.5">{row.has_exception ? '•' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
