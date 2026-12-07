import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, EmptyPanel, Select, Sheet, StatusBadge } from '../../../shared/ui';
import { coverageQuery } from '../api/queries';
import { useChannels } from '../hooks/use-channels';
import { useCountries } from '../hooks/use-countries';
import { useEnvironment } from '../hooks/use-environment';
import { downloadCsv, toCsv } from '../lib/coverage-csv';
import { flagOf } from '../lib/flags';
import { shippingMessages as m } from '../lib/messages';

type CoveragePanelProps = { open: boolean; onOpenChange: (open: boolean) => void };

/** The coverage report of F17 §12.3: per country of a channel, the zones covering it and the gaps. */
export function CoveragePanel({ open, onOpenChange }: CoveragePanelProps) {
  const t = useT();
  const format = useFormat();
  const channels = useChannels();
  const { api, environmentId } = useEnvironment();
  const { name } = useCountries();
  const [picked, setPicked] = useState<string | null>(null);
  const channelId = picked ?? channels[0]?.id ?? '';
  const coverage = useQuery({
    ...coverageQuery(api, environmentId, channelId),
    enabled: open && channelId !== '',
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
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.coverage.title)}
      description={t(m.coverage.body)}
      size="xl"
      footer={
        <>
          <Button disabled={rows.length === 0} onClick={exportCsv}>
            {t(m.coverage.export)}
          </Button>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.coverage.close)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <label className="flex max-w-xs flex-col gap-1 text-sm font-medium">
          {t(m.coverage.channel)}
          <Select
            aria-label={t(m.coverage.channel)}
            value={channelId}
            placeholder={t(m.coverage.pick)}
            onValueChange={setPicked}
            options={channels.map((channel) => ({
              value: channel.id,
              label: `${channel.name} (${channel.currency})`,
            }))}
          />
        </label>
        {coverage.isPending && channelId !== '' ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.coverage.loading)}
          </p>
        ) : null}
        {coverage.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.coverage.failed)}
          </p>
        ) : null}
        {coverage.data && rows.length === 0 ? <EmptyPanel title={t(m.coverage.empty)} /> : null}
        {rows.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg border-border border-b text-left text-xs">
                <th className="py-1.5 font-medium">{t(m.coverage.country)}</th>
                <th className="py-1.5 font-medium">{t(m.coverage.coveredBy)}</th>
                <th className="py-1.5 font-medium">{t(m.coverage.defaultUsed)}</th>
                <th className="py-1.5 text-right font-medium">{t(m.coverage.methods)}</th>
                <th className="py-1.5 text-right font-medium">{t(m.coverage.warehouses)}</th>
                <th className="py-1.5 font-medium">{t(m.coverage.warnings)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.country} className="border-border border-b align-top">
                  <td className="py-1.5">
                    <span aria-hidden="true">{flagOf(row.country)}</span> {name(row.country)}
                  </td>
                  <td className="py-1.5">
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
                  <td className="py-1.5">{row.default_used ? t(m.coverage.yes) : ''}</td>
                  <td className="num py-1.5 text-right">{format.number(row.method_count)}</td>
                  <td className="num py-1.5 text-right">{format.number(row.warehouse_count)}</td>
                  <td className="py-1.5">
                    <span className="flex flex-wrap gap-1">
                      {row.warnings.map((warning) => (
                        <StatusBadge
                          key={warning}
                          tone={warning === 'NOT_COVERED' ? 'bad' : 'warn'}
                        >
                          {t(m.coverage.warning[warning])}
                        </StatusBadge>
                      ))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </Sheet>
  );
}
