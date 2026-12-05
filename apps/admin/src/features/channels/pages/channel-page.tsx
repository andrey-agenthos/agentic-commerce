import { callOperation, ApiRequestError } from '@commerce/api-client';
import {
  CHANNEL_TYPES,
  URL_TEMPLATE_KEYS,
  channelActivate,
  channelDeactivate,
  channelDuplicate,
  channelSetCountries,
  channelSetDefault,
  channelSetLocales,
  channelUpdate,
  type Channel,
} from '@commerce/contracts';
import { useState } from 'react';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Dialog,
  PageHeader,
  inputClass,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { channelQuery } from '../api/queries';
import { ChannelForm, type ChannelField } from '../components/channel-form';
import {
  generalPayload,
  generalValues,
  marketsValues,
  splitList,
  storefrontPayload,
  storefrontValues,
} from '../lib/convert';
import { channelMessages as m } from '../lib/messages';
import { channelTabs } from '../lib/tab-registry';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/channels/$channelId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const TABS = ['general', 'markets', 'storefront'] as const;
export type ChannelDetailTab = (typeof TABS)[number];

export function ChannelPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { channelId } = route.useParams();
  const { tab } = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: channel } = useSuspenseQuery(channelQuery(api, environmentId, channelId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'channels:write');
  const key = channelQuery(api, environmentId, channelId).queryKey;

  const remember = (next: Channel) => {
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: ['channel.list'] });
  };
  const lifecycle = useMutation({
    mutationFn: (action: 'activate' | 'deactivate' | 'default') => {
      const input = { id: channel.id };
      if (action === 'activate') return callOperation(client, channelActivate, input);
      if (action === 'deactivate') return callOperation(client, channelDeactivate, input);
      return callOperation(client, channelSetDefault, input);
    },
    onSuccess: (next) => {
      remember(next);
    },
  });
  const [duplicating, setDuplicating] = useState(false);
  const [copyName, setCopyName] = useState('');
  const duplicate = useMutation({
    mutationFn: () => callOperation(client, channelDuplicate, { id: channel.id, name: copyName }),
    onSuccess: async (copy) => {
      void queryClient.invalidateQueries({ queryKey: ['channel.list'] });
      await navigate({ params: { channelId: copy.id }, search: { tab: 'general' } });
      setDuplicating(false);
    },
  });
  const extraTabs = channelTabs().filter(
    (extra) => extra.permission === undefined || can(dashboard.permissions, extra.permission),
  );
  const blockers =
    lifecycle.error instanceof ApiRequestError
      ? (lifecycle.error.body?.errors ?? []).flatMap((item) => {
          const checks = item.details?.['checks'];
          return Array.isArray(checks) ? (checks as { message: string }[]) : [];
        })
      : [];

  const update = async (payload: Record<string, unknown>) => {
    remember(
      await callOperation(client, channelUpdate, {
        ...payload,
        id: channel.id,
        expected_version: channel.version,
      }),
    );
  };

  const typeOptions = CHANNEL_TYPES.map((value) => ({ value, label: m.types[value] }));
  const general: ChannelField[] = [
    { name: 'name', label: m.fields.name, kind: 'text' },
    {
      name: 'slug',
      label: m.fields.slug,
      kind: 'text',
      ...(channel.first_activated_at ? { locked: m.detail.slugLocked } : {}),
    },
    { name: 'code', label: m.fields.code, kind: 'text' },
    { name: 'channel_type', label: m.fields.channelType, kind: 'select', options: typeOptions },
    { name: 'description', label: m.fields.description, kind: 'textarea' },
    { name: 'color', label: m.fields.color, kind: 'text', placeholder: '#2563EB' },
    { name: 'timezone', label: m.fields.timezone, kind: 'text', placeholder: 'Europe/Sarajevo' },
    { name: 'external_reference', label: m.fields.externalReference, kind: 'text' },
  ];
  const markets: ChannelField[] = [
    {
      name: 'currency_code',
      label: m.fields.currency,
      kind: 'text',
      ...(channel.has_orders ? { locked: m.detail.currencyLocked } : {}),
    },
    {
      name: 'countries',
      label: m.fields.countries,
      kind: 'text',
      hint: m.fields.countriesHint,
    },
    { name: 'default_country', label: m.fields.defaultCountry, kind: 'text' },
    { name: 'locales', label: m.fields.locales, kind: 'text', hint: m.fields.localesHint },
    { name: 'default_locale', label: m.fields.defaultLocale, kind: 'text' },
  ];
  const storefront: ChannelField[] = [
    { name: 'storefront_base_url', label: m.fields.baseUrl, kind: 'text' },
    {
      name: 'allowed_origins',
      label: m.fields.allowedOrigins,
      kind: 'textarea',
      hint: m.fields.allowedOriginsHint,
    },
    ...URL_TEMPLATE_KEYS.map((templateKey): ChannelField => ({
      name: `url_templates.${templateKey}`,
      label: m.templates[templateKey],
      kind: 'text',
      placeholder: channel.effective_url_templates[templateKey] ?? '',
    })),
  ];

  const saveMarkets = async (values: Record<string, string>, changed: string[]) => {
    let latest = channel;
    const next = (patch: Channel) => {
      latest = patch;
    };
    if (changed.includes('currency_code') || changed.includes('default_country')) {
      // The default country must be valid for the countries as they are now, so update it last when the list grows.
    }
    if (changed.includes('countries')) {
      next(
        await callOperation(client, channelSetCountries, {
          id: channel.id,
          countries: splitList((values['countries'] ?? '').toUpperCase()),
        }),
      );
    }
    if (changed.includes('locales') || changed.includes('default_locale')) {
      next(
        await callOperation(client, channelSetLocales, {
          id: channel.id,
          locales: splitList(values['locales'] ?? ''),
          default_locale: values['default_locale'] ?? channel.default_locale,
        }),
      );
    }
    const patch: Record<string, unknown> = {};
    if (changed.includes('currency_code')) patch['currency_code'] = values['currency_code'];
    if (changed.includes('default_country')) patch['default_country'] = values['default_country'];
    if (Object.keys(patch).length > 0) {
      next(
        await callOperation(client, channelUpdate, {
          ...patch,
          id: channel.id,
          expected_version: latest.version,
        }),
      );
    }
    remember(latest);
  };

  return (
    <>
      <PageHeader
        title={channel.name}
        actions={
          canWrite ? (
            <>
              <Button
                onClick={() => {
                  setCopyName('');
                  setDuplicating(true);
                }}
              >
                {t(m.duplicate.action)}
              </Button>
              {!channel.is_default ? (
                <Button
                  disabled={lifecycle.isPending}
                  onClick={() => {
                    lifecycle.mutate('default');
                  }}
                >
                  {t(m.actions.setDefault)}
                </Button>
              ) : null}
              {channel.status === 'active' ? (
                <Button
                  disabled={lifecycle.isPending}
                  onClick={() => {
                    lifecycle.mutate('deactivate');
                  }}
                >
                  {t(m.actions.deactivate)}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={lifecycle.isPending}
                  onClick={() => {
                    lifecycle.mutate('activate');
                  }}
                >
                  {t(m.actions.activate)}
                </Button>
              )}
            </>
          ) : null
        }
      >
        <StatusBadge tone={channel.status === 'active' ? 'ok' : 'neutral'}>
          {t(m.status[channel.status])}
        </StatusBadge>
        {channel.is_default ? (
          <StatusBadge tone="info">{t(m.detail.defaultBadge)}</StatusBadge>
        ) : null}
        <Tabs
          value={tab}
          onValueChange={(value) => {
            void navigate({ search: { tab: value } });
          }}
        >
          <TabsList>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
            {extraTabs.map((extra) => (
              <TabsTrigger key={extra.key} value={extra.key}>
                {t(extra.label)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {lifecycle.error ? (
        <div role="alert" className="text-bad-fg px-6 pt-4 text-sm">
          {blockers.length > 0 ? <p>{t(m.detail.notReady)}</p> : null}
          <ul className="list-disc pl-5">
            {blockers.length > 0 ? (
              blockers.map((check) => <li key={check.message}>{check.message}</li>)
            ) : (
              <li>
                {lifecycle.error instanceof ApiRequestError
                  ? lifecycle.error.message
                  : t(m.actions.failed)}
              </li>
            )}
          </ul>
        </div>
      ) : null}
      {/* The form follows the saved snapshot through its `values`; the key only separates the tabs. */}
      {tab === 'general' ? (
        <ChannelForm
          key="general"
          fields={general}
          values={generalValues(channel)}
          canWrite={canWrite}
          save={(values, changed) => update(generalPayload(values, changed))}
        />
      ) : null}
      {tab === 'markets' ? (
        <ChannelForm
          key="markets"
          fields={markets}
          values={marketsValues(channel)}
          canWrite={canWrite}
          save={saveMarkets}
        />
      ) : null}
      {tab === 'storefront' ? (
        <ChannelForm
          key="storefront"
          fields={storefront}
          values={storefrontValues(channel)}
          canWrite={canWrite}
          save={(values, changed) => update(storefrontPayload(values, changed))}
        />
      ) : null}
      {extraTabs.map((extra) =>
        tab === extra.key ? (
          <extra.component key={extra.key} channel={channel} canWrite={canWrite} />
        ) : null,
      )}
      <Dialog
        open={duplicating}
        onOpenChange={setDuplicating}
        title={t(m.duplicate.title)}
        description={t(m.duplicate.body)}
        footer={
          <Button
            variant="primary"
            disabled={duplicate.isPending || copyName.trim() === ''}
            onClick={() => {
              duplicate.mutate();
            }}
          >
            {t(m.duplicate.submit)}
          </Button>
        }
      >
        <label htmlFor="channel-copy-name" className="text-sm font-medium">
          {t(m.fields.name)}
        </label>
        <input
          id="channel-copy-name"
          type="text"
          className={inputClass}
          value={copyName}
          onChange={(event) => {
            setCopyName(event.target.value);
          }}
        />
        {duplicate.error ? (
          <p role="alert" className="text-bad-fg mt-2 text-xs">
            {duplicate.error instanceof ApiRequestError
              ? duplicate.error.message
              : t(m.actions.failed)}
          </p>
        ) : null}
      </Dialog>
    </>
  );
}
