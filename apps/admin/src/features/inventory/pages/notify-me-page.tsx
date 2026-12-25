import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  PURCHASABLE_STATES,
  STOCK_NOTIFICATION_STATUS_VALUES,
  stockNotificationRequestCancel,
  stockNotificationRequestCreate,
  stockNotificationRequestDispatchNow,
  variantList,
  type StockNotificationRequest,
  type stockNotificationRequestSummary,
} from '@commerce/contracts';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ImageOff } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import type { z } from 'zod';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  addDays,
  EntityPicker,
  instantFromWallTime,
  type PickerOption,
} from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  DatePicker,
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
  thumbnailsQuery,
  type NotifyMeRequestsFilter,
} from '../api/queries';
import { AVAILABILITY_STATE } from '../components/variant-stock-card';
import { inventoryMessages } from '../lib/messages';

const m = inventoryMessages.notifyMe;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const ALL = 'all';
type Status = (typeof STOCK_NOTIFICATION_STATUS_VALUES)[number];
type Summary = z.output<typeof stockNotificationRequestSummary.output>;
type SummaryRow = Summary['items'][number];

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
  const canSeeMessages = can(dashboard.permissions, 'messages:read');
  const [tab, setTab] = useState<'summary' | 'requests'>('summary');
  const [filter, setFilter] = useState<NotifyMeRequestsFilter>({
    channelId: null,
    status: null,
    variantId: null,
    from: null,
    to: null,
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
        ) : (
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
            canSeePeople={canSeePeople}
            canSeeMessages={canSeeMessages}
            timeZone={dashboard.store_settings.timezone}
          />
        )}
      </div>
      {creating ? (
        <CreateDialog
          environmentId={environmentId}
          channels={dashboard.channels}
          locales={dashboard.content_locales}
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

  const thumbnails = useQuery(
    thumbnailsQuery(
      api,
      environmentId,
      data.items.flatMap((row) => row.thumbnail ?? []),
    ),
  ).data;

  if (data.items.length === 0) {
    return (
      <>
        <DeliveryWarning delivery={data.email_delivery} />
        <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
      </>
    );
  }
  return (
    <>
      <DeliveryWarning delivery={data.email_delivery} />
      <table className="w-full text-sm" data-testid="notify-me-summary">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.column.variant)}</th>
            <th className="py-1 font-normal">{t(m.column.channel)}</th>
            <th className="py-1 text-right font-normal">{t(m.column.pending)}</th>
            <th className="py-1 font-normal">{t(m.column.oldest)}</th>
            <th className="py-1 font-normal">{t(m.column.state)}</th>
            <th className="py-1 text-right font-normal">{t(m.column.sellable)}</th>
            <th className="py-1 font-normal" />
          </tr>
        </thead>
        <tbody>
          {data.items.map((row) => (
            <tr key={`${row.variant_id}:${row.channel_id}`} className="border-border border-t">
              <td className="py-1.5">
                <span className="flex items-center gap-2">
                  <Thumbnail url={row.thumbnail ? thumbnails?.get(row.thumbnail) : undefined} />
                  <ProductName row={row} />
                </span>
              </td>
              <td className="py-1.5">{channelName(row.channel_id)}</td>
              <td className="num py-1.5 text-right">{format.number(row.pending_count)}</td>
              <td className="py-1.5">{format.relative(row.oldest_at)}</td>
              <td className="py-1.5">
                {row.state === null ? null : (
                  <StatusBadge tone={AVAILABILITY_STATE[row.state]?.tone ?? 'neutral'}>
                    {t(AVAILABILITY_STATE[row.state]?.label ?? m.column.state)}
                  </StatusBadge>
                )}
              </td>
              <td className="num py-1.5 text-right">{format.number(row.quantity_sellable)}</td>
              <td className="flex justify-end gap-2 py-1.5">
                <Button
                  onClick={() => {
                    onView(row);
                  }}
                >
                  {t(m.viewRequests)}
                </Button>
                {canWrite && row.state !== null && PURCHASABLE_STATES.includes(row.state) ? (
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

/** §12.12: why the requests wait although items are back, with the setting that fixes it. */
function DeliveryWarning({ delivery }: { delivery: Summary['email_delivery'] }) {
  const t = useT();
  const base = useStoreBase();
  if (delivery === 'ready') return null;
  const messaging = delivery === 'not_configured';
  const reason = {
    off: m.delivery.off,
    superseded: m.delivery.superseded,
    not_configured: m.delivery.notConfigured,
  }[delivery];
  return (
    <div role="status" className="bg-warn-bg text-warn-fg rounded-lg p-3 text-sm">
      <p className="font-medium">{t(m.delivery.title)}</p>
      <p>{t(reason)}</p>
      <p>
        <a
          className="underline"
          href={`${base}/settings/${messaging ? 'messaging' : 'notifications'}`}
        >
          {t(messaging ? m.delivery.openMessaging : m.delivery.openNotifications)}
        </a>
      </p>
    </div>
  );
}

function useStoreBase(): string {
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  return `/${orgSlug}/${storeSlug}/${envSlug}`;
}

function Thumbnail({ url }: { url: string | undefined }) {
  const t = useT();
  return url === undefined ? (
    <span
      role="img"
      aria-label={t(m.noThumbnail)}
      className="bg-subtle text-muted-fg flex size-8 shrink-0 items-center justify-center rounded"
    >
      <ImageOff aria-hidden="true" className="size-4" />
    </span>
  ) : (
    <img src={url} alt="" className="size-8 shrink-0 rounded object-cover" />
  );
}

/** The product, a link to it, over the variant's name and SKU. */
function ProductName({
  row,
}: {
  row: Pick<SummaryRow, 'product_id' | 'product_name' | 'variant_name' | 'sku'>;
}) {
  const base = useStoreBase();
  const variant = [row.variant_name, row.sku].filter(Boolean).join(' · ');
  return (
    <span className="flex min-w-0 flex-col">
      <a className="truncate hover:underline" href={`${base}/products/${row.product_id}`}>
        {row.product_name}
      </a>
      {variant === '' ? null : <span className="text-muted-fg num text-xs">{variant}</span>}
    </span>
  );
}

const languageName = (code: string) =>
  new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;

function RequestsView({
  environmentId,
  filter,
  variantSku,
  onFilter,
  channelName,
  canWrite,
  canSeePeople,
  canSeeMessages,
  timeZone,
}: {
  environmentId: string;
  filter: NotifyMeRequestsFilter;
  variantSku: string | null;
  onFilter: (patch: Partial<NotifyMeRequestsFilter>) => void;
  channelName: (id: string) => string;
  canWrite: boolean;
  canSeePeople: boolean;
  canSeeMessages: boolean;
  timeZone: string;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const base = useStoreBase();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  /** Midnight of a calendar day in the store's time zone. */
  const startOf = (day: string) =>
    day === '' ? null : (instantFromWallTime(`${day}T00:00`, timeZone)?.toISOString() ?? null);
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
        <DatePicker
          className="w-40"
          aria-label={t(m.createdFrom)}
          placeholder={t(m.createdFrom)}
          value={from}
          onChange={(day) => {
            setFrom(day);
            onFilter({ from: startOf(day) });
          }}
        />
        <DatePicker
          className="w-40"
          aria-label={t(m.createdTo)}
          placeholder={t(m.createdTo)}
          value={to}
          onChange={(day) => {
            setTo(day);
            onFilter({ to: startOf(day === '' ? '' : addDays(day, 1)) });
          }}
        />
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
              {canSeePeople ? <th className="py-1 font-normal">{t(m.column.customer)}</th> : null}
              <th className="py-1 font-normal">{t(m.column.variant)}</th>
              <th className="py-1 font-normal">{t(m.column.channel)}</th>
              <th className="py-1 font-normal">{t(m.column.status)}</th>
              <th className="py-1 font-normal">{t(m.column.created)}</th>
              <th className="py-1 font-normal">{t(m.column.notified)}</th>
              {canSeeMessages ? <th className="py-1 font-normal">{t(m.column.message)}</th> : null}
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
                {canSeePeople ? (
                  <td className="py-1.5">
                    {row.customer_id === null ? null : (
                      <a className="hover:underline" href={`${base}/customers/${row.customer_id}`}>
                        {row.customer_name ?? row.customer_id}
                      </a>
                    )}
                  </td>
                ) : null}
                <td className="py-1.5">
                  <ProductName row={row} />
                </td>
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
                {canSeeMessages ? (
                  <td className="py-1.5">
                    {row.message_id === null ? null : (
                      <a className="underline" href={`${base}/messages?message=${row.message_id}`}>
                        {t(m.openMessage)}
                      </a>
                    )}
                  </td>
                ) : null}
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
  locales,
  onClose,
}: {
  environmentId: string;
  channels: readonly { id: string; name: string }[];
  locales: readonly string[];
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [variant, setVariant] = useState<PickerOption | null>(null);
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [delivery, setDelivery] = useState<'email' | 'sms'>('email');
  const [contact, setContact] = useState('');
  const [locale, setLocale] = useState(ALL);
  const [consent, setConsent] = useState<ConsentSource | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const consentLabel: Record<ConsentSource, string> = {
    admin_phone: t(m.consentPhone),
    admin_email: t(m.consentEmail),
    admin_in_store: t(m.consentStore),
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (variant === null) {
      setProblem(t(m.variantRequired));
      return;
    }
    if (consent === null) {
      setProblem(t(m.consentRequired));
      return;
    }
    setProblem(null);
    try {
      await callOperation({ ...api, environmentId }, stockNotificationRequestCreate, {
        variant_id: variant.id,
        channel_id: channelId,
        ...(delivery === 'email' ? { email: contact.trim() } : { phone: contact.trim() }),
        delivery_channel: delivery,
        ...(locale === ALL ? {} : { locale }),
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
        <div className="flex flex-col gap-1 text-sm">
          <span aria-hidden="true">{t(m.findVariant)}</span>
          <EntityPicker
            label={t(m.findVariant)}
            value={variant === null ? [] : [variant]}
            queryKey={['notify-me-variant-picker']}
            search={async (query) => {
              const page = await callOperation({ ...api, environmentId }, variantList, {
                first: 20,
                search: query,
              });
              return page.items.map((item) => ({
                id: item.id,
                label: item.display_name,
                secondary: item.sku ?? undefined,
              }));
            }}
            onChange={(picked) => {
              setVariant(picked[0] ?? null);
            }}
          />
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.channel)}
          <Select
            value={channelId}
            onValueChange={setChannelId}
            options={channels.map((channel) => ({ value: channel.id, label: channel.name }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.deliveryChannel)}
          <Select
            value={delivery}
            onValueChange={(value) => {
              setDelivery(value as typeof delivery);
              setContact('');
            }}
            options={[
              { value: 'email', label: t(m.byEmail) },
              { value: 'sms', label: t(m.bySms) },
            ]}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(delivery === 'email' ? m.email : m.phone)}
          <Input
            required
            type={delivery === 'email' ? 'email' : 'tel'}
            value={contact}
            onChange={(event) => {
              setContact(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.language)}
          <Select
            value={locale}
            onValueChange={setLocale}
            options={[
              { value: ALL, label: t(m.channelLanguage) },
              ...locales.map((code) => ({ value: code, label: languageName(code) })),
            ]}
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
