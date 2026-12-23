import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  STOCK_NOTIFICATION_STATUS_VALUES,
  stockNotificationRequestCancel,
  stockNotificationRequestCreate,
  stockNotificationRequestDispatchNow,
  type StockNotificationRequest,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import {
  notifyMeRequestsQuery,
  notifyMeSummaryQuery,
  type NotifyMeRequestsFilter,
} from '../api/queries';
import { inventoryMessages } from '../lib/messages';

const m = inventoryMessages.notifyMe;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const ALL = 'all';
type Status = (typeof STOCK_NOTIFICATION_STATUS_VALUES)[number];
type SummaryRow = {
  variant_id: string;
  sku: string | null;
  channel_id: string;
  pending_count: number;
  oldest_at: string;
};

const STATUS_TONE: Record<Status, StatusTone> = {
  pending: 'info',
  queued: 'info',
  notified: 'ok',
  cancelled: 'neutral',
  expired: 'neutral',
  failed: 'bad',
};

function problemOf(error: unknown): { code: string | undefined; message: string | undefined } {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return { code: first?.code, message: first?.message };
}

/** F10 §12.12: who waits for out-of-stock variants, by variant and channel, and their requests. */
export function NotifyMePage() {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'inventory:write_notifications');
  const canSeePeople = can(dashboard.permissions, 'customers:read');
  const [tab, setTab] = useState<'summary' | 'requests'>('summary');
  const [filter, setFilter] = useState<NotifyMeRequestsFilter>({
    channelId: null,
    status: null,
    variantId: null,
  });
  const [variantSku, setVariantSku] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const channelName = (id: string) =>
    dashboard.channels.find((channel) => channel.id === id)?.name ?? id;

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                setCreating(true);
              }}
            >
              {t(m.create)}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as typeof tab);
          }}
        >
          <TabsList>
            <TabsTrigger value="summary">{t(m.summaryTab)}</TabsTrigger>
            <TabsTrigger value="requests">{t(m.requestsTab)}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="w-56">
          <Select
            aria-label={t(m.channel)}
            value={filter.channelId ?? ALL}
            onValueChange={(value) => {
              setFilter((previous) => ({ ...previous, channelId: value === ALL ? null : value }));
            }}
            options={[
              { value: ALL, label: t(m.allChannels) },
              ...dashboard.channels.map((channel) => ({ value: channel.id, label: channel.name })),
            ]}
          />
        </div>
        {tab === 'summary' ? (
          <SummaryView
            environmentId={environmentId}
            channelId={filter.channelId}
            channelName={channelName}
            canWrite={canWrite}
            onView={(row) => {
              setFilter((previous) => ({
                ...previous,
                channelId: row.channel_id,
                variantId: row.variant_id,
              }));
              setVariantSku(row.sku ?? row.variant_id);
              setTab('requests');
            }}
          />
        ) : canSeePeople ? (
          <RequestsView
            environmentId={environmentId}
            filter={filter}
            variantSku={variantSku}
            onFilter={(patch) => {
              setFilter((previous) => ({ ...previous, ...patch }));
              if (patch.variantId === null) setVariantSku(null);
            }}
            channelName={channelName}
            canWrite={canWrite}
          />
        ) : (
          <p className="text-muted-fg text-sm">{t(m.personalData)}</p>
        )}
      </div>
      {creating ? (
        <CreateDialog
          environmentId={environmentId}
          channels={dashboard.channels}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </>
  );
}

function SummaryView({
  environmentId,
  channelId,
  channelName,
  canWrite,
  onView,
}: {
  environmentId: string;
  channelId: string | null;
  channelName: (id: string) => string;
  canWrite: boolean;
  onView: (row: SummaryRow) => void;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(notifyMeSummaryQuery(api, environmentId, channelId));
  const [confirming, setConfirming] = useState<SummaryRow | null>(null);

  const notify = async (row: SummaryRow) => {
    try {
      const result = await callOperation(
        { ...api, environmentId },
        stockNotificationRequestDispatchNow,
        { variant_id: row.variant_id, channel_id: row.channel_id },
      );
      show({
        message: t(m.notified, {
          queued: result.queued,
          failed: result.failed,
          pending: result.pending,
        }),
      });
      await queryClient.invalidateQueries();
    } catch (error) {
      const problem = problemOf(error);
      show({
        message:
          problem.code === 'NOT_AVAILABLE' ? t(m.notAvailable) : (problem.message ?? t(m.failed)),
      });
    }
  };

  if (data.items.length === 0) {
    return <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />;
  }
  return (
    <>
      <table className="w-full text-sm" data-testid="notify-me-summary">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.column.variant)}</th>
            <th className="py-1 font-normal">{t(m.column.channel)}</th>
            <th className="py-1 text-right font-normal">{t(m.column.pending)}</th>
            <th className="py-1 font-normal">{t(m.column.oldest)}</th>
            <th className="py-1 font-normal" />
          </tr>
        </thead>
        <tbody>
          {data.items.map((row) => (
            <tr key={`${row.variant_id}:${row.channel_id}`} className="border-border border-t">
              <td className="num py-1.5">{row.sku ?? row.variant_id}</td>
              <td className="py-1.5">{channelName(row.channel_id)}</td>
              <td className="num py-1.5 text-right">{format.number(row.pending_count)}</td>
              <td className="py-1.5">{format.relative(row.oldest_at)}</td>
              <td className="flex justify-end gap-2 py-1.5">
                <Button
                  onClick={() => {
                    onView(row);
                  }}
                >
                  {t(m.viewRequests)}
                </Button>
                {canWrite ? (
                  <Button
                    onClick={() => {
                      setConfirming(row);
                    }}
                  >
                    {t(m.notifyNow)}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {confirming === null ? null : (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          title={t(m.notifyTitle)}
          body={t(m.notifyBody, {
            count: confirming.pending_count,
            sku: confirming.sku ?? confirming.variant_id,
          })}
          confirmLabel={t(m.notifyNow)}
          onConfirm={() => {
            const row = confirming;
            setConfirming(null);
            void notify(row);
          }}
        />
      )}
    </>
  );
}

function RequestsView({
  environmentId,
  filter,
  variantSku,
  onFilter,
  channelName,
  canWrite,
}: {
  environmentId: string;
  filter: NotifyMeRequestsFilter;
  variantSku: string | null;
  onFilter: (patch: Partial<NotifyMeRequestsFilter>) => void;
  channelName: (id: string) => string;
  canWrite: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const requests = useInfiniteQuery(notifyMeRequestsQuery(api, environmentId, filter));
  const rows: StockNotificationRequest[] = requests.data?.pages.flatMap((page) => page.items) ?? [];

  const cancel = async () => {
    try {
      const result = await callOperation(client, stockNotificationRequestCancel, {
        ids: [...selected],
      });
      const refused = result.results.filter((entry) => entry.error !== null).length;
      show({ message: t(m.cancelled, { count: result.results.length - refused, refused }) });
      setSelected(new Set());
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-44">
          <Select
            aria-label={t(m.status)}
            value={filter.status ?? ALL}
            onValueChange={(value) => {
              onFilter({ status: value === ALL ? null : (value as Status) });
            }}
            options={[
              { value: ALL, label: t(m.allStatuses) },
              ...STOCK_NOTIFICATION_STATUS_VALUES.map((status) => ({
                value: status,
                label: t(m.statusLabel[status]),
              })),
            ]}
          />
        </div>
        {filter.variantId === null ? null : (
          <Button
            onClick={() => {
              onFilter({ variantId: null });
            }}
          >
            {t(m.variantFilter, { sku: variantSku ?? filter.variantId })}
          </Button>
        )}
        {canWrite && selected.size > 0 ? (
          <Button
            variant="danger"
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t(m.cancelSelected, { count: selected.size })}
          </Button>
        ) : null}
      </div>
      {requests.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.noRequests)}</p>
      ) : (
        <table className="w-full text-sm" data-testid="notify-me-requests">
          <thead>
            <tr className="text-muted-fg text-left">
              {canWrite ? <th className="w-8 py-1" /> : null}
              <th className="py-1 font-normal">{t(m.column.recipient)}</th>
              <th className="py-1 font-normal">{t(m.column.channel)}</th>
              <th className="py-1 font-normal">{t(m.column.status)}</th>
              <th className="py-1 font-normal">{t(m.column.created)}</th>
              <th className="py-1 font-normal">{t(m.column.notified)}</th>
              <th className="py-1 font-normal">{t(m.column.source)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                {canWrite ? (
                  <td className="py-1.5">
                    <Checkbox
                      aria-label={t(m.column.select)}
                      checked={selected.has(row.id)}
                      onCheckedChange={(checked) => {
                        setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(row.id);
                          else next.delete(row.id);
                          return next;
                        });
                      }}
                    />
                  </td>
                ) : null}
                <td className="py-1.5">{row.email ?? row.phone ?? ''}</td>
                <td className="py-1.5">{channelName(row.channel_id)}</td>
                <td className="py-1.5">
                  <StatusBadge tone={STATUS_TONE[row.status]}>
                    {t(m.statusLabel[row.status])}
                  </StatusBadge>
                </td>
                <td className="py-1.5">{format.dateTime(row.created_at)}</td>
                <td className="py-1.5">
                  {row.notified_at === null ? '' : format.dateTime(row.notified_at)}
                </td>
                <td className="py-1.5">{row.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {requests.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void requests.fetchNextPage();
            }}
          >
            {t(m.loadMore)}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.cancelTitle)}
        body={t(m.cancelBody)}
        confirmLabel={t(m.cancelSelected, { count: selected.size })}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void cancel();
        }}
      />
    </div>
  );
}

const CONSENT_SOURCES = ['admin_phone', 'admin_email', 'admin_in_store'] as const;
type ConsentSource = (typeof CONSENT_SOURCES)[number];

function CreateDialog({
  environmentId,
  channels,
  onClose,
}: {
  environmentId: string;
  channels: readonly { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [variantId, setVariantId] = useState('');
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState<ConsentSource | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const consentLabel: Record<ConsentSource, string> = {
    admin_phone: t(m.consentPhone),
    admin_email: t(m.consentEmail),
    admin_in_store: t(m.consentStore),
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (consent === null) {
      setProblem(t(m.consentRequired));
      return;
    }
    setProblem(null);
    try {
      await callOperation({ ...api, environmentId }, stockNotificationRequestCreate, {
        variant_id: variantId.trim(),
        channel_id: channelId,
        email: email.trim(),
        delivery_channel: 'email',
        consent: { source: consent },
      });
      show({ message: t(m.created) });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.createTitle)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.variantId)}
          <Input
            required
            value={variantId}
            onChange={(event) => {
              setVariantId(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.channel)}
          <Select
            value={channelId}
            onValueChange={setChannelId}
            options={channels.map((channel) => ({ value: channel.id, label: channel.name }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.email)}
          <Input
            required
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.consentSource)}
          <Select
            value={consent ?? ''}
            onValueChange={(value) => {
              setConsent(value as ConsentSource);
            }}
            placeholder={t(m.consentSource)}
            options={CONSENT_SOURCES.map((source) => ({
              value: source,
              label: consentLabel[source],
            }))}
          />
        </label>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.submit)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
