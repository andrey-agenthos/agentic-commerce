import { ApiRequestError, callOperation } from '@commerce/api-client';
import { channelOrderSettingsUpdate, type ChannelOrderSettings } from '@commerce/contracts';
import { useQueryClient, useSuspenseQueries, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery, storeHref } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { SettingsForm, SettingsSection } from '../../../shared/settings';
import { Button, EmptyPanel, Input, PageHeader, Switch, useToast } from '../../../shared/ui';
import { channelOrderSettingsQuery, draftChannelsQuery } from '../api/queries';
import { overviewMessages as m, settingsMessages } from '../lib/settings-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/orders/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Column = {
  key: keyof typeof m.help & keyof ChannelOrderSettings;
  kind: 'boolean' | 'days';
  /** A number of days that can be left empty. */
  nullable?: boolean;
};

/** §12.9a settings (the §5.14 fields of the overview), grouped by the moment they matter. */
const GROUPS: readonly {
  title: MessageDescriptor;
  help: MessageDescriptor;
  columns: readonly Column[];
}[] = [
  {
    title: m.groups.confirmation,
    help: m.groups.confirmationHelp,
    columns: [
      { key: 'auto_confirm_orders', kind: 'boolean' },
      { key: 'allow_unpaid_orders', kind: 'boolean' },
      { key: 'delete_expired_orders_after_days', kind: 'days', nullable: true },
    ],
  },
  {
    title: m.groups.fulfillment,
    help: m.groups.fulfillmentHelp,
    columns: [
      { key: 'fulfillment_requires_approval', kind: 'boolean' },
      { key: 'allow_unpaid_fulfillment', kind: 'boolean' },
      { key: 'capture_on_fulfillment', kind: 'boolean' },
      { key: 'auto_fulfill_gift_cards', kind: 'boolean' },
    ],
  },
  {
    title: m.groups.returns,
    help: m.groups.returnsHelp,
    columns: [{ key: 'return_window_days', kind: 'days' }],
  },
];
const COLUMNS = GROUPS.flatMap((group) => group.columns);

type Cell = boolean | string;
type Edits = Record<string, Record<string, Cell>>;

const cellOf = (column: Column, settings: ChannelOrderSettings): Cell => {
  const value = settings[column.key];
  return column.kind === 'boolean' ? (value as boolean) : value === null ? '' : String(value);
};
const payloadOf = (column: Column, cell: Cell): unknown => {
  if (column.kind === 'boolean') return cell;
  const text = (cell as string).trim();
  if (text === '') return column.nullable ? null : undefined;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
};

/** F18 §12.9a: Settings › Orders & fulfillment — order policy across channels and the reasons. */
export function OrderSettingsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: channels } = useSuspenseQuery(draftChannelsQuery(api, environmentId));
  const settings = useSuspenseQueries({
    queries: channels.items.map((channel) =>
      channelOrderSettingsQuery(api, environmentId, channel.id),
    ),
  }).map((result) => result.data);
  const writable = can(dashboard.permissions, 'orders:settings');
  const [edits, setEdits] = useState<Edits>({});
  const [problems, setProblems] = useState<string[]>([]);
  const { show } = useToast();
  const [busy, setBusy] = useState(false);
  const base = storeHref({ orgSlug, storeSlug, envSlug });

  const cell = (channelId: string, column: Column, row: ChannelOrderSettings) =>
    edits[channelId]?.[column.key] ?? cellOf(column, row);
  const edit = (channelIds: readonly string[], column: Column, value: Cell) => {
    setEdits((current) => {
      const next = { ...current };
      for (const id of channelIds) next[id] = { ...next[id], [column.key]: value };
      return next;
    });
  };

  const changes = settings.flatMap((row) => {
    const patch: Record<string, unknown> = {};
    let valid = true;
    for (const column of COLUMNS) {
      const raw = edits[row.channel_id]?.[column.key];
      if (raw === undefined) continue;
      const value = payloadOf(column, raw);
      if (value === undefined) valid = false;
      else if (value !== row[column.key]) patch[column.key] = value;
    }
    return Object.keys(patch).length > 0 || !valid ? [{ row, patch, valid }] : [];
  });
  const invalid = changes.some((change) => !change.valid);

  const save = async () => {
    setBusy(true);
    setProblems([]);
    const failed: string[] = [];
    // One update per changed channel (no bulk operation yet); failures are shown per channel.
    for (const { row, patch } of changes) {
      try {
        await callOperation(client, channelOrderSettingsUpdate, {
          channel_id: row.channel_id,
          ...patch,
          ...(row.version > 0 ? { expected_version: row.version } : {}),
        });
        setEdits((current) =>
          Object.fromEntries(Object.entries(current).filter(([key]) => key !== row.channel_id)),
        );
      } catch (error) {
        const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
        const name = channels.items.find((channel) => channel.id === row.channel_id)?.name;
        failed.push(
          t(m.failed, { channel: name ?? row.channel_id, message: first?.message ?? '' }),
        );
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['channel_order_settings.get'] });
    setProblems(failed);
    if (failed.length === 0) show({ message: t(m.saved) });
    setBusy(false);
  };

  const ids = channels.items.map((channel) => channel.id);
  const channelOf = (id: string) => channels.items.find((channel) => channel.id === id);
  const go = (href: string) => (event: React.MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    void router.navigate({ href });
  };
  const linkClass = 'underline-offset-2 hover:underline';

  const settingRow = (column: Column) => {
    const label = t(settingsMessages.fields[column.key]);
    const first = settings[0];
    return (
      <tr key={column.key} className="align-top">
        <th scope="row" className="bg-bg sticky left-0 min-w-56 px-5 py-3 text-left font-normal">
          <span className="font-medium">{label}</span>
          <span className="text-muted-fg block text-xs leading-relaxed">
            {t(m.help[column.key])}
          </span>
          {writable && first && settings.length > 1 ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-fg -ml-2.5 text-xs font-normal"
              onClick={() => {
                edit(ids, column, cell(first.channel_id, column, first));
              }}
            >
              {t(m.applyAll, { channel: channelOf(first.channel_id)?.name ?? '' })}
            </Button>
          ) : null}
        </th>
        {settings.map((row) => {
          const value = cell(row.channel_id, column, row);
          const name = `${channelOf(row.channel_id)?.name ?? ''}: ${label}`;
          const bad = payloadOf(column, value) === undefined;
          return (
            <td key={row.channel_id} className="px-3 py-3">
              {column.kind === 'boolean' ? (
                <Switch
                  aria-label={name}
                  checked={value as boolean}
                  disabled={!writable}
                  onCheckedChange={(checked) => {
                    edit([row.channel_id], column, checked);
                  }}
                />
              ) : (
                <div className="flex w-32 flex-col gap-1">
                  <Input
                    aria-label={name}
                    className="w-24"
                    inputMode="numeric"
                    disabled={!writable}
                    placeholder={column.nullable ? t(settingsMessages.never) : undefined}
                    aria-invalid={bad ? true : undefined}
                    value={value as string}
                    onChange={(event) => {
                      edit([row.channel_id], column, event.target.value);
                    }}
                  />
                  {bad ? <span className="text-bad-fg text-xs">{t(m.invalidDays)}</span> : null}
                </div>
              )}
            </td>
          );
        })}
      </tr>
    );
  };

  return (
    <>
      <PageHeader title={t(m.title)} />
      <SettingsForm
        dirty={changes.length > 0}
        saving={busy}
        writable={writable}
        error={problems.length === 0 ? null : problems.join(' ')}
        errorCount={changes.filter((change) => !change.valid).length}
        onSubmit={() => {
          if (!invalid) void save();
        }}
        onDiscard={() => {
          setEdits({});
          setProblems([]);
        }}
      >
        {channels.items.length === 0 ? (
          <div className="surface-card">
            <EmptyPanel
              title={t(m.noChannels)}
              body={t(m.noChannelsHelp)}
              actions={
                <Button
                  onClick={() => {
                    void router.navigate({ href: `${base}/settings/channels/new` });
                  }}
                >
                  {t(m.createChannel)}
                </Button>
              }
            />
          </div>
        ) : (
          GROUPS.map((group) => (
            <SettingsSection
              key={group.title.key}
              title={t(group.title)}
              description={t(group.help)}
            >
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-border border-b text-left align-bottom text-xs">
                      <th className="bg-bg text-muted-fg sticky left-0 px-5 py-2.5 font-medium">
                        {t(m.setting)}
                      </th>
                      {settings.map((row) => {
                        const href = `${base}/settings/channels/${row.channel_id}?tab=orders`;
                        return (
                          <th key={row.channel_id} className="px-3 py-2.5 font-medium">
                            <a className={linkClass} href={href} onClick={go(href)}>
                              {channelOf(row.channel_id)?.name}
                            </a>
                            <span className="text-muted-fg ml-1.5 font-normal">
                              {channelOf(row.channel_id)?.currency_code}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-border divide-y">{group.columns.map(settingRow)}</tbody>
                </table>
              </div>
            </SettingsSection>
          ))
        )}
      </SettingsForm>
    </>
  );
}
