import { ApiRequestError, callOperation } from '@commerce/api-client';
import { channelOrderSettingsUpdate, type ChannelOrderSettings } from '@commerce/contracts';
import { useQueryClient, useSuspenseQueries, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery, storeHref } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Checkbox, Input, PageHeader } from '../../../shared/ui';
import {
  allReturnReasonsQuery,
  channelOrderSettingsQuery,
  draftChannelsQuery,
} from '../api/queries';
import { overviewMessages as m, reasonMessages, settingsMessages } from '../lib/settings-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/orders/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Column =
  | { key: keyof ChannelOrderSettings; kind: 'boolean'; label: MessageDescriptor }
  | { key: keyof ChannelOrderSettings; kind: 'days'; label: MessageDescriptor; nullable: boolean };

/** §12.9a matrix columns (the §5.14 fields of the Saleor-style overview). */
const COLUMNS: readonly Column[] = [
  {
    key: 'auto_confirm_orders',
    kind: 'boolean',
    label: settingsMessages.fields.auto_confirm_orders,
  },
  {
    key: 'auto_fulfill_gift_cards',
    kind: 'boolean',
    label: settingsMessages.fields.auto_fulfill_gift_cards,
  },
  {
    key: 'allow_unpaid_orders',
    kind: 'boolean',
    label: settingsMessages.fields.allow_unpaid_orders,
  },
  {
    key: 'delete_expired_orders_after_days',
    kind: 'days',
    nullable: true,
    label: settingsMessages.fields.delete_expired_orders_after_days,
  },
  {
    key: 'fulfillment_requires_approval',
    kind: 'boolean',
    label: settingsMessages.fields.fulfillment_requires_approval,
  },
  {
    key: 'allow_unpaid_fulfillment',
    kind: 'boolean',
    label: settingsMessages.fields.allow_unpaid_fulfillment,
  },
  {
    key: 'capture_on_fulfillment',
    kind: 'boolean',
    label: settingsMessages.fields.capture_on_fulfillment,
  },
  {
    key: 'return_window_days',
    kind: 'days',
    nullable: false,
    label: settingsMessages.fields.return_window_days,
  },
];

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
  const { data: reasons } = useSuspenseQuery(allReturnReasonsQuery(api, environmentId));
  const settings = useSuspenseQueries({
    queries: channels.items.map((channel) =>
      channelOrderSettingsQuery(api, environmentId, channel.id),
    ),
  }).map((result) => result.data);
  const writable = can(dashboard.permissions, 'orders:settings');
  const [edits, setEdits] = useState<Edits>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = storeHref({ orgSlug, storeSlug, envSlug });

  const cell = (channelId: string, column: Column, row: ChannelOrderSettings) =>
    edits[channelId]?.[column.key] ?? cellOf(column, row);
  const edit = (channelIds: readonly string[], column: Column, value: Cell) => {
    setSaved(false);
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
    setSaved(failed.length === 0);
    setBusy(false);
  };

  const ids = channels.items.map((channel) => channel.id);
  const returnCount = reasons.items.filter((reason) => reason.applies_to !== 'refund').length;
  const refundCount = reasons.items.filter((reason) => reason.applies_to !== 'return').length;
  const go = (href: string) => (event: React.MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    void router.navigate({ href });
  };
  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              disabled={busy || changes.length === 0 || invalid}
              onClick={() => void save()}
            >
              {t(m.save)}
            </Button>
          ) : null
        }
      />
      <div className="flex flex-col gap-6 p-6 text-sm">
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">{t(m.channels)}</h2>
          {channels.items.length === 0 ? <p>{t(m.noChannels)}</p> : null}
          <div className="overflow-x-auto">
            <table className="min-w-full">
              <thead className="text-muted-fg text-left align-bottom">
                <tr>
                  <th className="bg-surface sticky left-0 py-1 pr-3 font-normal">{t(m.channel)}</th>
                  {COLUMNS.map((column) => (
                    <th key={column.key} className="px-2 py-1 font-normal">
                      <div>{t(column.label)}</div>
                      {writable && settings[0] ? (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            const first = settings[0];
                            if (first) edit(ids, column, cell(first.channel_id, column, first));
                          }}
                        >
                          {t(m.applyAll)}
                        </Button>
                      ) : null}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {settings.map((row) => {
                  const channel = channels.items.find((entry) => entry.id === row.channel_id);
                  const href = `${base}/settings/channels/${row.channel_id}?tab=orders`;
                  return (
                    <tr key={row.channel_id} className="border-border border-t">
                      <td className="bg-surface sticky left-0 py-2 pr-3">
                        <div className="font-medium">{channel?.name}</div>
                        <div className="text-muted-fg">{channel?.currency_code}</div>
                      </td>
                      {COLUMNS.map((column) => {
                        const value = cell(row.channel_id, column, row);
                        const label = `${channel?.name ?? ''}: ${t(column.label)}`;
                        return (
                          <td key={column.key} className="px-2 py-2">
                            {column.kind === 'boolean' ? (
                              <Checkbox
                                aria-label={label}
                                checked={value as boolean}
                                disabled={!writable}
                                onCheckedChange={(checked) => {
                                  edit([row.channel_id], column, checked);
                                }}
                              />
                            ) : (
                              <Input
                                aria-label={label}
                                inputMode="numeric"
                                className="w-20"
                                disabled={!writable}
                                placeholder={
                                  column.nullable ? t(settingsMessages.never) : undefined
                                }
                                aria-invalid={payloadOf(column, value) === undefined}
                                value={value as string}
                                onChange={(event) => {
                                  edit([row.channel_id], column, event.target.value);
                                }}
                              />
                            )}
                          </td>
                        );
                      })}
                      <td className="py-2 pl-2">
                        <a
                          className="underline-offset-2 hover:underline"
                          href={href}
                          onClick={go(href)}
                        >
                          {t(m.openChannel)}
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {problems.map((problem) => (
            <p key={problem} role="alert" className="text-bad-fg">
              {problem}
            </p>
          ))}
          {saved ? <p role="status">{t(m.saved)}</p> : null}
        </section>
        <section className="border-border flex flex-col gap-1 rounded-lg border p-4">
          <h2 className="font-semibold">{t(reasonMessages.title)}</h2>
          <p className="text-muted-fg">
            {t(reasonMessages.card, { returns: returnCount, refunds: refundCount })}
          </p>
          <a
            className="underline-offset-2 hover:underline"
            href={`${base}/settings/orders/reasons`}
            onClick={go(`${base}/settings/orders/reasons`)}
          >
            {t(reasonMessages.open)}
          </a>
        </section>
      </div>
    </>
  );
}
