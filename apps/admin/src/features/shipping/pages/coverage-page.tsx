import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import { Button, EmptyPanel, PageHeader, Select, StatusBadge } from '../../../shared/ui';
import { coverageQuery } from '../api/queries';
import { useChannels } from '../hooks/use-channels';
import { useCountries } from '../hooks/use-countries';
import { useEnvironment } from '../hooks/use-environment';
import { downloadCsv, toCsv } from '../lib/coverage-csv';
import { flagOf } from '../lib/flags';
import { shippingMessages as m } from '../lib/messages';

/** `Settings › Shipping › Coverage` (F17 §12.3): per country of a channel, the zones covering it and the gaps. */
export function CoveragePage() {
  const t = useT();
  const format = useFormat();
  const channels = useChannels();
  const { api, environmentId } = useEnvironment();
  const { name } = useCountries();
  const [picked, setPicked] = useState<string | null>(null);
  const channelId = picked ?? channels[0]?.id ?? '';
  const coverage = useQuery({
    ...coverageQuery(api, environmentId, channelId),
    enabled: channelId !== '',
  });
  const rows = coverage.data?.countries ?? [];

  const exportCsv = () => {
    const channel = channels.find((item) => item.id === channelId);
    const header = [
      t(m.coverage.country),
      t(m.coverage.coveredBy),
      t(m.coverage.defaultUsed),
      t(m.coverage.methods),
      t(m.coverage.warehouses),
      t(m.coverage.warnings),
    ];
    const body = rows.map((row) => [
      `${row.country} ${name(row.country)}`,
      row.zones
        .map((zone) => `${zone.name} (${t(m.specificity[zone.specificity as 1 | 2 | 3])})`)
        .join('; '),
      row.default_used ? t(m.coverage.yes) : '',
      String(row.method_count),
      String(row.warehouse_count),
      row.warnings.map((warning) => t(m.coverage.warning[warning])).join('; '),
    ]);
    downloadCsv(
      `${t(m.coverage.csvFile)}-${channel?.code ?? channelId}.csv`,
      toCsv([header, ...body]),
    );
  };

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.coverage.title)}
        actions={
          <Button disabled={rows.length === 0} onClick={exportCsv}>
            {t(m.coverage.export)}
          </Button>
        }
      />
      <DataTableBar>
        <Select
          className="w-64"
          aria-label={t(m.coverage.channel)}
          value={channelId}
          placeholder={t(m.coverage.pick)}
          onValueChange={setPicked}
          options={channels.map((channel) => ({
            value: channel.id,
            label: `${channel.name} (${channel.currency})`,
          }))}
        />
        <p>{t(m.coverage.body)}</p>
      </DataTableBar>
      {coverage.isPending && channelId !== '' ? (
        <p role="status" className="text-muted-fg p-4 text-sm">
          {t(m.coverage.loading)}
        </p>
      ) : null}
      {coverage.isError ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {t(m.coverage.failed)}
          </p>
        </DataTableBar>
      ) : null}
      {coverage.data && rows.length === 0 ? <EmptyPanel title={t(m.coverage.empty)} /> : null}
      {rows.length > 0 ? (
        <DataTable label={t(m.coverage.title)} count={rows.length}>
          <thead>
            <tr>
              <th>{t(m.coverage.country)}</th>
              <th>{t(m.coverage.coveredBy)}</th>
              <th>{t(m.coverage.defaultUsed)}</th>
              <th className="text-right">{t(m.coverage.methods)}</th>
              <th className="text-right">{t(m.coverage.warehouses)}</th>
              <th>{t(m.coverage.warnings)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.country}>
                <td>
                  <span aria-hidden="true">{flagOf(row.country)}</span> {name(row.country)}
                </td>
                <td>
                  <span className="flex flex-wrap gap-1">
                    {row.zones.map((zone) => (
                      <StatusBadge key={zone.id} tone="neutral">
                        {t(m.coverage.zoneChip, {
                          zone: zone.name,
                          specificity: t(m.specificity[zone.specificity as 1 | 2 | 3]),
                        })}
                      </StatusBadge>
                    ))}
                  </span>
                </td>
                <td>{row.default_used ? t(m.coverage.yes) : ''}</td>
                <td className="num text-right">{format.number(row.method_count)}</td>
                <td className="num text-right">{format.number(row.warehouse_count)}</td>
                <td>
                  <span className="flex flex-wrap gap-1">
                    {row.warnings.map((warning) => (
                      <StatusBadge key={warning} tone={warning === 'NOT_COVERED' ? 'bad' : 'warn'}>
                        {t(m.coverage.warning[warning])}
                      </StatusBadge>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
    </DataTablePage>
  );
}
