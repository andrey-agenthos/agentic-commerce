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

/** F19 §12.14 Providers: one card per channel with its configs, health and actions. */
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
    <div className="flex flex-col gap-4 p-6">
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {notice !== null ? (
        <p role="status" className="text-ok-fg text-sm">
          {notice}
        </p>
      ) : null}
      {MESSAGING_CHANNEL_VALUES.map((channel) => {
        const configs = data.items.filter((item) => item.channel === channel);
        return (
          <section
            key={channel}
            aria-label={t(m.channel[channel])}
            className="border-border bg-panel rounded-lg border"
          >
            <h2 className="border-border border-b px-4 py-2 text-sm font-medium">
              {t(m.channel[channel])}
            </h2>
            {configs.length === 0 ? (
              <p className="text-muted-fg px-4 py-3 text-sm">{t(m.providers.none)}</p>
            ) : (
              <ul>
                {configs.map((config) => (
                  <li
                    key={config.id}
                    className="border-border flex flex-col gap-1 border-t px-4 py-3 first:border-t-0"
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-medium">{config.name}</span>
                      <span className="num text-muted-fg">{config.provider}</span>
                      <span className="text-muted-fg">{t(m.purpose[config.purpose])}</span>
                      {config.is_default ? (
                        <StatusBadge tone="info">{t(m.providers.default)}</StatusBadge>
                      ) : null}
                      <StatusBadge tone={STATUS_TONE[config.status]}>
                        {t(m.providers.status[config.status])}
                      </StatusBadge>
                      <span className="num text-muted-fg">
                        {t(m.providers.rate, {
                          rate: format.number(Number(config.rate_limit_per_second)),
                        })}
                      </span>
                      {writable ? (
                        <span className="ml-auto inline-flex gap-2">
                          <Button
                            disabled={run.isPending}
                            onClick={() => {
                              act('test', config);
                            }}
                          >
                            {t(m.providers.test)}
                          </Button>
                          {config.is_default ? null : (
                            <Button
                              disabled={run.isPending}
                              onClick={() => {
                                act('default', config);
                              }}
                            >
                              {t(m.providers.makeDefault)}
                            </Button>
                          )}
                          <Button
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
                            disabled={run.isPending}
                            onClick={() => {
                              setRemoving(config);
                            }}
                          >
                            {t(m.providers.remove)}
                          </Button>
                        </span>
                      ) : null}
                    </div>
                    {config.health.last_error ? (
                      <p className="text-bad-fg text-xs">
                        {t(m.providers.lastError, { error: config.health.last_error })}
                      </p>
                    ) : null}
                    {config.tracking_domain && config.tracking_domain_status ? (
                      <div className="flex items-center gap-2 text-xs">
                        <span className="num">
                          {t(m.providers.tracking, { domain: config.tracking_domain })}
                        </span>
                        <StatusBadge tone={TRACKING_TONE[config.tracking_domain_status]}>
                          {t(m.providers.trackingStatus[config.tracking_domain_status])}
                        </StatusBadge>
                        {config.tracking_domain_status === 'verified' ? null : (
                          <>
                            <span className="text-muted-fg num">
                              {t(m.providers.trackingHint, {
                                target: config.tracking_domain_target ?? '',
                              })}
                            </span>
                            {writable ? (
                              <Button
                                disabled={run.isPending}
                                onClick={() => {
                                  act('tracking', config);
                                }}
                              >
                                {t(m.providers.verifyTracking)}
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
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
    </div>
  );
}
