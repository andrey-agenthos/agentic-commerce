import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  NOTIFICATION_GROUPS,
  notificationSettingUpdate,
  type NotificationChannelSetting,
  type NotificationSetting,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  PageHeader,
  StatusBadge,
  Switch,
  Tooltip,
} from '../../../shared/ui';
import { notificationSettingsQuery } from '../api/queries';
import { NotificationSheet } from '../components/notification-sheet';
import { notificationMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/notifications');

type Open = { key: string; channel: string };

/** F19 §12.15 Settings › Notifications: the transactional and staff notifications (F19.12). */
export function NotificationSettingsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const scoped = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(notificationSettingsQuery(api, environmentId));
  const writable = can(dashboard.permissions, 'messages:configure');
  const canEditTemplates = can(dashboard.permissions, 'templates:read');
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [confirming, setConfirming] = useState<(() => void) | null>(null);

  const toggle = useMutation({
    mutationFn: (change: {
      notification_key: string;
      channel: NotificationChannelSetting['channel'];
      is_enabled: boolean;
      confirm_disable?: boolean;
    }) => callOperation(scoped, notificationSettingUpdate, change),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  const nameOf = (setting: NotificationSetting) =>
    m.names[setting.notification_key]
      ? t(m.names[setting.notification_key] ?? m.title)
      : setting.notification_key;
  const switchChannel = (setting: NotificationSetting, channel: NotificationChannelSetting) => {
    setProblem(null);
    const change = {
      notification_key: setting.notification_key,
      channel: channel.channel,
      is_enabled: !channel.is_enabled,
    };
    // BR-F19-103: turning off the order confirmation asks first.
    if (setting.notification_key === 'order.confirmation' && channel.is_enabled) {
      setConfirming(() => () => {
        toggle.mutate({ ...change, confirm_disable: true });
      });
      return;
    }
    toggle.mutate(change);
  };

  const opened = open ? data.items.find((item) => item.notification_key === open.key) : undefined;
  const openedChannel = opened?.channels.find((channel) => channel.channel === open?.channel);

  return (
    <>
      <PageHeader title={t(m.title)} />
      <div className="flex flex-col gap-4 p-6">
        {data.email_provider_missing ? (
          <p role="alert" className="text-warn-fg flex flex-wrap gap-1 text-sm">
            <span>{t(m.providerMissing)}</span>
            <Link
              className="underline"
              to="/$orgSlug/$storeSlug/$envSlug/settings/messaging"
              params={params}
              search={{ tab: 'providers' }}
            >
              {t(m.providerLink)}
            </Link>
          </p>
        ) : null}
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {NOTIFICATION_GROUPS.map((group) => {
          const items = data.items.filter((item) => item.group === group);
          if (items.length === 0) return null;
          const title = t(m.groups[group] ?? m.title);
          return (
            <section key={group} aria-label={title} className="surface-card overflow-x-auto p-5">
              <h2 className="mb-2 text-sm font-semibold">{title}</h2>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-fg text-left">
                    <th scope="col" className="w-1/4 py-1">
                      {t(m.columns.name)}
                    </th>
                    <th scope="col">{t(m.columns.channels)}</th>
                    <th scope="col">{t(m.columns.template)}</th>
                    <th scope="col">{t(m.columns.status)}</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const name = nameOf(item);
                    const enabled = item.channels.some((channel) => channel.is_enabled);
                    const superseded = item.channels.some(
                      (channel) => channel.superseded_by_journey_id !== null,
                    );
                    const template = item.channels.find((c) => c.template_id !== null);
                    return (
                      <tr key={item.notification_key} className="border-border border-t align-top">
                        <th scope="row" className="py-2 text-left font-medium">
                          {name}
                          {item.overridden_sales_channel_ids.length > 0 ? (
                            <div className="text-muted-fg text-xs font-normal">
                              {t(m.overridden, { count: item.overridden_sales_channel_ids.length })}
                            </div>
                          ) : null}
                        </th>
                        <td className="py-2">
                          <div className="flex flex-wrap gap-3">
                            {item.channels.map((channel) => {
                              const label = t(m.channel[channel.channel] ?? m.title);
                              const control = (
                                <label className="flex items-center gap-1.5">
                                  <Switch
                                    aria-label={`${name}: ${label}`}
                                    checked={channel.is_enabled}
                                    disabled={!writable || toggle.isPending}
                                    onCheckedChange={() => {
                                      switchChannel(item, channel);
                                    }}
                                  />
                                  <span className={channel.deliverable ? '' : 'text-muted-fg'}>
                                    {label}
                                  </span>
                                </label>
                              );
                              return channel.deliverable || item.audience === 'staff' ? (
                                <span key={channel.channel}>{control}</span>
                              ) : (
                                <Tooltip key={channel.channel} content={t(m.notDeliverable)}>
                                  <span>{control}</span>
                                </Tooltip>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-2">
                          {template?.template_id && canEditTemplates ? (
                            <Link
                              className="hover:underline"
                              to="/$orgSlug/$storeSlug/$envSlug/templates/$templateId"
                              params={{ ...params, templateId: template.template_id }}
                            >
                              {t(m.editTemplate)}
                            </Link>
                          ) : null}
                        </td>
                        <td className="py-2">
                          {superseded ? (
                            <StatusBadge tone="info">{t(m.status.superseded)}</StatusBadge>
                          ) : enabled ? (
                            <StatusBadge tone="ok">{t(m.status.enabled)}</StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral">{t(m.status.disabled)}</StatusBadge>
                          )}
                        </td>
                        <td className="py-2 text-right">
                          <Button
                            aria-label={`${t(m.configure)}: ${name}`}
                            onClick={() => {
                              setProblem(null);
                              setOpen({
                                key: item.notification_key,
                                channel: item.channels[0]?.channel ?? 'email',
                              });
                            }}
                          >
                            {t(m.configure)}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
      {opened && openedChannel ? (
        <NotificationSheet
          key={`${opened.notification_key}:${openedChannel.channel}`}
          client={api}
          environmentId={environmentId}
          setting={opened}
          channel={openedChannel}
          name={nameOf(opened)}
          writable={writable}
          canResend={writable}
          onConfirmDisable={(save) => {
            setConfirming(() => save);
          }}
          onClose={() => {
            setOpen(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next) setConfirming(null);
        }}
        title={t(m.disableConfirmation.title)}
        body={t(m.disableConfirmation.body)}
        confirmLabel={t(m.disableConfirmation.confirm)}
        destructive
        onConfirm={() => {
          confirming?.();
          setConfirming(null);
        }}
      />
    </>
  );
}
