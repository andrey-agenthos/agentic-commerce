import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { EmptyPanel, ErrorPanel, StatusBadge, type StatusTone } from '../../../shared/ui';
import { integrationLogsQuery } from '../api/queries';
import { integrationsMessages as m } from '../lib/messages';

const LEVEL_TONE: Record<'debug' | 'info' | 'warn' | 'error', StatusTone> = {
  debug: 'neutral',
  info: 'info',
  warn: 'warn',
  error: 'bad',
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  connectionId: string;
  canRead: boolean;
};

/** F24 §12.4 tab 7, read-only: the redacted logs of the connection, newest first. */
export function LogsPanel({ client, environmentId, connectionId, canRead }: Props) {
  const t = useT();
  const format = useFormat();
  const { data, error, isPending, refetch } = useQuery({
    ...integrationLogsQuery(client, environmentId, connectionId),
    enabled: canRead,
  });
  if (!canRead) return <p className="text-muted-fg text-sm">{t(m.logs.forbidden)}</p>;
  if (error) {
    return (
      <ErrorPanel
        error={error}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  if (isPending) return <p className="text-muted-fg text-sm">{t(m.connections.loading)}</p>;
  if (data.items.length === 0) return <EmptyPanel title={t(m.logs.empty)} />;
  return (
    <table className="w-full text-sm">
      <thead className="text-muted-fg text-left text-xs">
        <tr>
          <th className="py-2 pr-3 font-medium">{t(m.logs.time)}</th>
          <th className="py-2 pr-3 font-medium">{t(m.logs.kind)}</th>
          <th className="py-2 pr-3 font-medium">{t(m.logs.level)}</th>
          <th className="py-2 pr-3 font-medium">{t(m.logs.method)}</th>
          <th className="py-2 pr-3 font-medium">{t(m.logs.status)}</th>
          <th className="py-2 pr-3 font-medium">{t(m.logs.duration)}</th>
          <th className="py-2 font-medium">{t(m.logs.error)}</th>
        </tr>
      </thead>
      <tbody>
        {data.items.map((log) => (
          <tr key={log.id} className="border-border border-t align-top">
            <td className="num py-2 pr-3 whitespace-nowrap">{format.dateTime(log.created_at)}</td>
            <td className="py-2 pr-3">{t(m.logs.kinds[log.kind])}</td>
            <td className="py-2 pr-3">
              <StatusBadge tone={LEVEL_TONE[log.level]}>{t(m.logs.levels[log.level])}</StatusBadge>
            </td>
            <td className="num py-2 pr-3">{log.method ?? ''}</td>
            <td className="num py-2 pr-3">{log.status_code ?? ''}</td>
            <td className="num py-2 pr-3">
              {log.duration_ms === null ? '' : t(m.testResult.latency, { ms: log.duration_ms })}
            </td>
            <td className="py-2">
              {log.error_code ? <span className="num text-xs">{log.error_code}</span> : null}
              {log.error_message ? <p className="text-muted-fg">{log.error_message}</p> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
