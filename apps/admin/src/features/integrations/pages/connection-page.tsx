import { callOperation } from '@commerce/api-client';
import { integrationConnectionUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { PageHeader, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import {
  CONNECTION_GET_KEY,
  CONNECTION_LIST_KEY,
  integrationConnectionQuery,
  integrationDefinitionQuery,
} from '../api/queries';
import { ConnectionActions } from '../components/connection-actions';
import { CredentialsPanel } from '../components/credentials-panel';
import { LogsPanel } from '../components/logs-panel';
import { SettingsForm } from '../components/settings-form';
import { ConnectionStatusBadge, HealthBadge } from '../components/status-badges';
import { integrationsMessages as m } from '../lib/messages';
import { schemaFields } from '../lib/schema-fields';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/extensions/integrations/$connectionId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F24 §12.4: one connection with overview, settings, credentials and logs. */
export function ConnectionPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { connectionId, ...target } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: connection } = useSuspenseQuery(
    integrationConnectionQuery(api, environmentId, connectionId),
  );
  const { data: definition } = useSuspenseQuery(
    integrationDefinitionQuery(api, environmentId, connection.definition_key),
  );
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'integrations:write');
  const canDelete = can(dashboard.permissions, 'integrations:delete');
  const canManage = can(dashboard.permissions, 'integrations:manage_credentials');
  const canReadLogs = can(dashboard.permissions, 'integrations:read_logs');
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const tab = search.tab ?? 'overview';
  const settingFields = schemaFields(definition.settings_schema, 'settings');

  const row = (label: string, value: string | null) => (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-fg text-xs">{label}</dt>
      <dd className="text-sm">{value ?? ''}</dd>
    </div>
  );

  return (
    <>
      <PageHeader
        title={connection.name}
        actions={
          <ConnectionActions
            connection={connection}
            client={client}
            canWrite={canWrite}
            canDelete={canDelete}
            onProblem={setProblem}
            onDeleted={() => {
              void router.navigate({
                to: '/$orgSlug/$storeSlug/$envSlug/extensions/integrations',
                params: target,
                search: { tab: 'connections' },
              });
            }}
          />
        }
      >
        <ConnectionStatusBadge status={connection.status} />
        <HealthBadge status={connection.health.status} />
        {connection.mode === 'test' ? (
          <StatusBadge tone="warn">{t(m.modes.test)}</StatusBadge>
        ) : null}
        <Tabs
          value={tab}
          onValueChange={(next) => {
            void navigate({
              search: {
                tab:
                  next === 'settings' || next === 'credentials' || next === 'logs'
                    ? next
                    : undefined,
              },
            });
          }}
        >
          <TabsList>
            <TabsTrigger value="overview">{t(m.detail.overview)}</TabsTrigger>
            <TabsTrigger value="settings">{t(m.detail.settings)}</TabsTrigger>
            <TabsTrigger value="credentials">{t(m.detail.credentials)}</TabsTrigger>
            <TabsTrigger value="logs">{t(m.detail.logs)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="flex flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {tab === 'overview' ? (
          <div className="flex flex-col gap-5">
            <dl className="grid max-w-2xl grid-cols-2 gap-4">
              {row(
                t(m.detail.account),
                connection.external_account
                  ? `${connection.external_account.name ?? ''} ${connection.external_account.id}`.trim()
                  : t(m.detail.noAccount),
              )}
              {row(t(m.connections.mode), t(m.modes[connection.mode]))}
              {row(
                t(m.detail.connectedAt),
                connection.connected_at ? format.dateTime(connection.connected_at) : null,
              )}
              {row(
                t(m.connections.lastSuccess),
                connection.last_success_at
                  ? format.relative(connection.last_success_at)
                  : t(m.connections.never),
              )}
              {row(t(m.detail.healthMessage), connection.health.message)}
              {row(t(m.detail.statusReason), connection.status_reason)}
              {row(t(m.detail.lastError), connection.last_error?.message ?? null)}
            </dl>
            <section className="flex flex-col gap-1.5">
              <h2 className="text-sm font-semibold">{t(m.detail.usedBy)}</h2>
              {connection.used_by.length === 0 ? (
                <p className="text-muted-fg text-sm">{t(m.detail.usedByNone)}</p>
              ) : (
                <ul className="text-sm">
                  {connection.used_by.map((ref) => (
                    <li key={`${ref.module}:${ref.type}:${ref.id}`}>{ref.name}</li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}
        {tab === 'settings' ? (
          <>
            {saved ? (
              <p role="status" className="text-ok-fg text-sm">
                {t(m.detail.saved)}
              </p>
            ) : null}
            <SettingsForm
              key={connection.version}
              fields={settingFields}
              settings={connection.settings}
              name={connection.name}
              idPrefix="setting"
              submitLabel={m.actions.save}
              disabled={!canWrite}
              onSubmit={async ({ name, settings }) => {
                setSaved(false);
                await callOperation(client, integrationConnectionUpdate, {
                  id: connection.id,
                  expected_version: connection.version,
                  name,
                  settings,
                });
                setSaved(true);
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: CONNECTION_GET_KEY }),
                  queryClient.invalidateQueries({ queryKey: CONNECTION_LIST_KEY }),
                ]);
              }}
            />
          </>
        ) : null}
        {tab === 'credentials' ? (
          <CredentialsPanel
            key={connection.version}
            connection={connection}
            definition={definition}
            client={client}
            canManage={canManage}
          />
        ) : null}
        {tab === 'logs' ? (
          <LogsPanel
            client={client}
            environmentId={environmentId}
            connectionId={connection.id}
            canRead={canReadLogs}
          />
        ) : null}
      </div>
    </>
  );
}
