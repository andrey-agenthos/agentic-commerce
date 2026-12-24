import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  MESSAGING_CHANNEL_VALUES,
  messagingChannelConfigDelete,
  messagingChannelConfigDisable,
  messagingChannelConfigTest,
  messagingChannelConfigUpdate,
  trackingDomainVerify,
  type ChannelConfig,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, DataTableGroup, RowActions } from '../../../shared/list';
import { Button, ConfirmDialog, StatusBadge, type StatusTone } from '../../../shared/ui';
import { channelConfigsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';
import { ProviderForm } from './provider-form';

const STATUS_TONE: Record<ChannelConfig['status'], StatusTone> = {
  active: 'ok',
  disabled: 'neutral',
  error: 'bad',
};
const TRACKING_TONE: Record<'pending' | 'verified' | 'failed', StatusTone> = {
  pending: 'warn',
  verified: 'ok',
  failed: 'bad',
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  canListConnections: boolean;
  adding: boolean;
  onAdding: (open: boolean) => void;
};

/** F19 §12.14 Providers: one group of rows per channel with its configs, health and actions. */
export function ProvidersTab(props: Props) {
  const { client, environmentId, writable } = props;
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const { data } = useSuspenseQuery(channelConfigsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ChannelConfig | null>(null);

  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const refresh = () => queryClient.invalidateQueries();
  const run = useMutation({
    mutationFn: async ({ action, config }: { action: string; config: ChannelConfig }) => {
      setProblem(null);
      setNotice(null);
      switch (action) {
        case 'test': {
          const result = await callOperation(scoped, messagingChannelConfigTest, { id: config.id });
          if (result.ok) setNotice(t(m.providers.testOk));
          else setProblem(result.error?.message ?? t(m.failed));
          return;
        }
        case 'toggle':
          await callOperation(scoped, messagingChannelConfigDisable, {
            id: config.id,
            enabled: config.status === 'disabled',
          });
          return;
        case 'default':
          await callOperation(scoped, messagingChannelConfigUpdate, {
            id: config.id,
            is_default: true,
          });
          return;
        case 'tracking':
          await callOperation(scoped, trackingDomainVerify, { channel_config_id: config.id });
          return;
        case 'remove':
          await callOperation(scoped, messagingChannelConfigDelete, { id: config.id });
          return;
      }
    },
    onSuccess: refresh,
    onError: failed,
  });
  const act = (action: string, config: ChannelConfig) => {
    run.mutate({ action, config });
  };

  return (
    <>
      {problem !== null ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      {notice !== null ? (
        <DataTableBar>
          <p role="status" className="text-ok-fg">
            {notice}
          </p>
        </DataTableBar>
      ) : null}
      <DataTable label={t(m.tabs.providers)} count={data.items.length}>
        <thead>
          <tr>
            <th scope="col">{t(m.providers.column.name)}</th>
            <th scope="col">{t(m.providers.column.purpose)}</th>
            <th scope="col">{t(m.providers.column.status)}</th>
            <th scope="col">{t(m.providers.column.rate)}</th>
            <th scope="col">{t(m.providers.column.tracking)}</th>
            <th scope="col" />
          </tr>
        </thead>
        {MESSAGING_CHANNEL_VALUES.map((channel) => {
          const configs = data.items.filter((item) => item.channel === channel);
          return (
            <DataTableGroup key={channel} label={t(m.channel[channel])} columns={6}>
              {configs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-muted-fg">
                    {t(m.providers.none)}
                  </td>
                </tr>
              ) : (
                configs.map((config) => (
                  <tr key={config.id}>
                    <td>
                      <span className="flex items-center gap-2">
                        <span className="font-medium">{config.name}</span>
                        <span className="num text-muted-fg">{config.provider}</span>
                        {config.is_default ? (
                          <StatusBadge tone="info">{t(m.providers.default)}</StatusBadge>
                        ) : null}
                      </span>
                    </td>
                    <td>{t(m.purpose[config.purpose])}</td>
                    <td>
                      <StatusBadge tone={STATUS_TONE[config.status]}>
                        {t(m.providers.status[config.status])}
                      </StatusBadge>
                      {config.health.last_error ? (
                        <p className="text-bad-fg mt-0.5 text-xs">
                          {t(m.providers.lastError, { error: config.health.last_error })}
                        </p>
                      ) : null}
                    </td>
                    <td className="num">
                      {t(m.providers.rate, {
                        rate: format.number(Number(config.rate_limit_per_second)),
                      })}
                    </td>
                    <td>
                      {config.tracking_domain && config.tracking_domain_status ? (
                        <>
                          <span className="flex items-center gap-2">
                            <span className="num">{config.tracking_domain}</span>
                            <StatusBadge tone={TRACKING_TONE[config.tracking_domain_status]}>
                              {t(m.providers.trackingStatus[config.tracking_domain_status])}
                            </StatusBadge>
                            {writable && config.tracking_domain_status !== 'verified' ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={run.isPending}
                                onClick={() => {
                                  act('tracking', config);
                                }}
                              >
                                {t(m.providers.verifyTracking)}
                              </Button>
                            ) : null}
                          </span>
                          {config.tracking_domain_status === 'verified' ? null : (
                            <p className="text-muted-fg num text-xs">
                              {t(m.providers.trackingHint, {
                                target: config.tracking_domain_target ?? '',
                              })}
                            </p>
                          )}
                        </>
                      ) : null}
                    </td>
                    <td>
                      {writable ? (
                        <RowActions>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={run.isPending}
                            onClick={() => {
                              act('test', config);
                            }}
                          >
                            {t(m.providers.test)}
                          </Button>
                          {config.is_default ? null : (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={run.isPending}
                              onClick={() => {
                                act('default', config);
                              }}
                            >
                              {t(m.providers.makeDefault)}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={run.isPending}
                            onClick={() => {
                              act('toggle', config);
                            }}
                          >
                            {t(
                              config.status === 'disabled'
                                ? m.providers.enable
                                : m.providers.disable,
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={run.isPending}
                            onClick={() => {
                              setRemoving(config);
                            }}
                          >
                            {t(m.providers.remove)}
                          </Button>
                        </RowActions>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </DataTableGroup>
          );
        })}
      </DataTable>
      {props.adding ? (
        <ProviderForm
          client={client}
          environmentId={environmentId}
          canListConnections={props.canListConnections}
          onClose={() => {
            props.onAdding(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.providers.removeTitle, { name: removing?.name ?? '' })}
        body={t(m.providers.removeBody)}
        confirmLabel={t(m.providers.remove)}
        destructive
        onConfirm={() => {
          if (removing) act('remove', removing);
          setRemoving(null);
        }}
      />
    </>
  );
}
