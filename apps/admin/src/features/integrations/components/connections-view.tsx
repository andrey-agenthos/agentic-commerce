import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, EmptyPanel, StatusBadge } from '../../../shared/ui';
import { integrationConnectionsQuery } from '../api/queries';
import { integrationCategoryMessages, integrationsMessages as m } from '../lib/messages';
import type { ConnectTarget } from './catalog-view';
import { ConnectionActions } from './connection-actions';
import { ConnectionStatusBadge, HealthBadge, needsAttention } from './status-badges';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  canWrite: boolean;
  canDelete: boolean;
  target: ConnectTarget;
  onBrowse: () => void;
};

/** F24 §12.3: connections with status and health, a banner for the ones that need attention. */
export function ConnectionsView({
  client,
  environmentId,
  canWrite,
  canDelete,
  target,
  onBrowse,
}: Props) {
  const t = useT();
  const format = useFormat();
  const [problem, setProblem] = useState<string | null>(null);
  const { data } = useQuery(integrationConnectionsQuery(client, environmentId));

  if (data === undefined)
    return <p className="text-muted-fg p-6 text-sm">{t(m.connections.loading)}</p>;
  if (data.items.length === 0) {
    return (
      <EmptyPanel
        title={t(m.connections.empty)}
        body={t(m.connections.emptyBody)}
        actions={<Button onClick={onBrowse}>{t(m.connections.browse)}</Button>}
      />
    );
  }
  const attention = data.items.filter(needsAttention);
  return (
    <div className="flex flex-col gap-3 p-4">
      {attention.length > 0 ? (
        <p
          role="alert"
          className="border-bad-dot bg-bad-bg text-bad-fg rounded-md border px-3 py-2 text-sm"
        >
          {t(m.connections.problems, { count: attention.length })}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      <table className="w-full text-sm">
        <thead className="text-muted-fg text-left text-xs">
          <tr>
            <th className="py-2 pr-3 font-medium">{t(m.connections.name)}</th>
            <th className="py-2 pr-3 font-medium">{t(m.connections.category)}</th>
            <th className="py-2 pr-3 font-medium">{t(m.connections.status)}</th>
            <th className="py-2 pr-3 font-medium">{t(m.connections.health)}</th>
            <th className="py-2 pr-3 font-medium">{t(m.connections.mode)}</th>
            <th className="py-2 pr-3 font-medium">{t(m.connections.lastSuccess)}</th>
            <th className="py-2 font-medium">
              <span className="sr-only">{t(m.connections.actions)}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((connection) => (
            <tr key={connection.id} className="border-border border-t">
              <td className="py-2 pr-3">
                <Link
                  to="/$orgSlug/$storeSlug/$envSlug/extensions/integrations/$connectionId"
                  params={{ ...target, connectionId: connection.id }}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {connection.name}
                </Link>
                <div className="text-muted-fg num text-xs">{connection.definition_key}</div>
              </td>
              <td className="py-2 pr-3">{t(integrationCategoryMessages[connection.category])}</td>
              <td className="py-2 pr-3">
                <ConnectionStatusBadge status={connection.status} />
              </td>
              <td className="py-2 pr-3">
                <HealthBadge status={connection.health.status} />
              </td>
              <td className="py-2 pr-3">
                {connection.mode === 'test' ? (
                  <StatusBadge tone="warn">{t(m.modes.test)}</StatusBadge>
                ) : (
                  t(m.modes.live)
                )}
              </td>
              <td className="py-2 pr-3">
                {connection.last_success_at
                  ? format.relative(connection.last_success_at)
                  : t(m.connections.never)}
              </td>
              <td className="py-2">
                <div className="flex items-center justify-end gap-1.5">
                  <ConnectionActions
                    connection={connection}
                    client={client}
                    canWrite={canWrite}
                    canDelete={canDelete}
                    onProblem={setProblem}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
