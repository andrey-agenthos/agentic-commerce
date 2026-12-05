import { callOperation } from '@commerce/api-client';
import { taxSimulate, type TaxClass, type TaxResult } from '@commerce/contracts';
import { useMutation, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, inputClass } from '../../../shared/ui';
import { simulatorChannelsQuery } from '../api/queries';
import { taxMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/taxes');

type Row = { key: number; tax_class_id: string; total: string; quantity: string };
let nextKey = 1;
const emptyRow = (): Row => ({ key: nextKey++, tax_class_id: '', total: '', quantity: '1' });

/** F12 §12.7 Simulator: a calculation with the flat rates and a trace of how it came about. */
export function SimulatorTab({ classes }: { classes: TaxClass[] }) {
  const t = useT();
  const router = useRouter();
  const { api } = router.options.context;
  const { environmentId } = storeRoute.useRouteContext();
  const { data: channels } = useSuspenseQuery(simulatorChannelsQuery(api, environmentId));
  const [channelId, setChannelId] = useState('');
  const [country, setCountry] = useState('');
  const [area, setArea] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [emptyRow()]);
  const [shipping, setShipping] = useState('');

  const run = useMutation({
    mutationFn: () =>
      callOperation({ ...api, environmentId }, taxSimulate, {
        channel_id: channelId,
        address: { country, ...(area === '' ? {} : { country_area: area }) },
        lines: rows
          .filter((row) => row.total !== '')
          .map((row) => ({
            ...(row.tax_class_id === '' ? {} : { tax_class_id: row.tax_class_id }),
            quantity: Number(row.quantity) || 1,
            total: row.total,
          })),
        ...(shipping === '' ? {} : { shipping: { total: shipping } }),
      }),
  });
  const result: TaxResult | undefined = run.data;
  const ready =
    channelId !== '' && /^[A-Z]{2}$/.test(country) && rows.some((row) => row.total !== '');

  const setRow = (index: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  };

  return (
    <section className="flex max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.simulator.channel)}
          <select
            className={inputClass}
            value={channelId}
            onChange={(event) => {
              setChannelId(event.target.value);
            }}
          >
            <option value="" />
            {channels.items.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.simulator.country)}
          <input
            className={`${inputClass} num w-20`}
            maxLength={2}
            value={country}
            onChange={(event) => {
              setCountry(event.target.value.toUpperCase());
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.simulator.area)}
          <input
            className={`${inputClass} num w-28`}
            value={area}
            onChange={(event) => {
              setArea(event.target.value);
            }}
          />
        </label>
      </div>

      <div className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <div key={row.key} className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">
              {t(m.simulator.line, { number: index + 1 })}
              <select
                className={inputClass}
                value={row.tax_class_id}
                onChange={(event) => {
                  setRow(index, { tax_class_id: event.target.value });
                }}
              >
                <option value="">{t(m.simulator.defaultClass)}</option>
                {classes.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.simulator.total)}
              <input
                className={`${inputClass} num w-28`}
                inputMode="decimal"
                aria-label={`${t(m.simulator.total)} ${String(index + 1)}`}
                value={row.total}
                onChange={(event) => {
                  setRow(index, { total: event.target.value });
                }}
              />
            </label>
          </div>
        ))}
        <div>
          <Button
            onClick={() => {
              setRows((current) => [...current, emptyRow()]);
            }}
          >
            {t(m.simulator.addLine)}
          </Button>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.simulator.shipping)}
          <input
            className={`${inputClass} num w-28`}
            inputMode="decimal"
            value={shipping}
            onChange={(event) => {
              setShipping(event.target.value);
            }}
          />
        </label>
      </div>

      <div className="flex items-center gap-3">
        <Button
          variant="primary"
          disabled={!ready || run.isPending}
          onClick={() => {
            run.mutate();
          }}
        >
          {t(m.simulator.run)}
        </Button>
        {channelId === '' ? (
          <span className="text-muted-fg text-sm">{t(m.simulator.needChannel)}</span>
        ) : null}
      </div>

      {run.error ? (
        <p role="alert" className="text-bad-fg text-sm">
          {run.error.message}
        </p>
      ) : null}

      {result ? (
        <div className="flex flex-col gap-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th scope="col">{t(m.simulator.taxClass)}</th>
                <th scope="col">{t(m.simulator.scheme)}</th>
                <th scope="col">{t(m.simulator.country)}</th>
                <th scope="col">{t(m.simulator.rate)}</th>
                <th scope="col">{t(m.simulator.net)}</th>
                <th scope="col">{t(m.simulator.tax)}</th>
                <th scope="col">{t(m.simulator.gross)}</th>
              </tr>
            </thead>
            <tbody>
              {[...result.lines, ...(result.shipping ? [result.shipping] : [])].map((line) => (
                <tr key={line.id} className="border-border border-t">
                  <td>{line.tax_class_name}</td>
                  <td>{t(m.simulator.schemes[line.tax_scheme])}</td>
                  <td className="num">{line.tax_country}</td>
                  <td className="num">{t(m.simulator.ratePercent, { rate: line.tax_rate })}</td>
                  <td className="num">{line.total_net}</td>
                  <td className="num">{line.tax_amount}</td>
                  <td className="num">{line.total_gross}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-border border-t font-medium">
                <td colSpan={4}>{t(m.simulator.totals)}</td>
                <td className="num">{result.totals.net}</td>
                <td className="num">{result.totals.tax}</td>
                <td className="num">{result.totals.gross}</td>
              </tr>
            </tfoot>
          </table>
          <details>
            <summary className="cursor-pointer text-sm">{t(m.simulator.trace)}</summary>
            <pre className="num mt-2 overflow-auto text-xs">
              {JSON.stringify(result.trace, null, 2)}
            </pre>
          </details>
          <div>
            <Button
              onClick={() => {
                void navigator.clipboard.writeText(JSON.stringify(result, null, 2));
              }}
            >
              {t(m.simulator.copy)}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
