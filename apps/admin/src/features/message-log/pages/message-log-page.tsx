import {
  DROP_REASON_TEXTS,
  MESSAGE_CHANNEL_VALUES,
  MESSAGE_DROP_REASON_VALUES,
  MESSAGE_SOURCE_TYPE_VALUES,
  MESSAGE_STATUS_VALUES,
  type Message,
} from '@commerce/contracts';
import { useInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import {
  Button,
  EmptyPanel,
  ErrorPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
} from '../../../shared/ui';
import { messagesQuery } from '../api/queries';
import { MessageDrawer } from '../components/message-drawer';
import { messageLogMessages as m } from '../lib/messages';
import { MESSAGE_RANGES, type MessageLogSearch } from '../lib/search';
import { STATUS_TONE } from '../lib/status';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/messages');

/** F19 §12.18 Marketing › Message log: filters in the URL, cursor-paged table, detail drawer. */
export function MessageLogPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { environmentId } = route.useRouteContext();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canResend = can(dashboard.permissions, 'messages:configure');
  const [technical] = useTechnicalDetails(api, environmentId);

  const query = useInfiniteQuery(messagesQuery(api, environmentId, search));
  const messages = query.data?.pages.flatMap((page) => page.items) ?? [];
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  // Infinite scroll: an observer on the end of the list synchronizes with the viewport (05 FE-20).
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasNextPage || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((hits) => {
      if (hits.some((hit) => hit.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  function update(next: Partial<MessageLogSearch>) {
    void navigate({
      search: (previous) => {
        const merged = { ...previous, ...next };
        return Object.fromEntries(
          Object.entries(merged).filter(([, value]) => value !== undefined && value !== ''),
        );
      },
      replace: true,
    });
  }

  const filtered = Object.keys(search).some((key) => key !== 'message' && key !== 'range');
  const sourceOf = (message: Message) =>
    message.notification_key ?? message.journey_id ?? message.broadcast_id ?? '';

  return (
    <>
      <PageHeader title={t(m.title)} />
      <form
        role="search"
        aria-label={t(m.filtersLabel)}
        className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <Select
          aria-label={t(m.range.label)}
          className="w-40!"
          value={search.range ?? '7d'}
          onValueChange={(value) => {
            update({ range: MESSAGE_RANGES.find((range) => range === value) });
          }}
          options={MESSAGE_RANGES.map((range) => ({ value: range, label: t(m.range[range]) }))}
        />
        <Select
          aria-label={t(m.filter.status)}
          className="w-36!"
          value={search.status ?? ''}
          onValueChange={(value) => {
            update({ status: MESSAGE_STATUS_VALUES.find((status) => status === value) });
          }}
          options={[
            { value: '', label: t(m.any.status) },
            ...MESSAGE_STATUS_VALUES.map((status) => ({
              value: status,
              label: t(m.status[status]),
            })),
          ]}
        />
        <Select
          aria-label={t(m.filter.channel)}
          className="w-36!"
          value={search.channel ?? ''}
          onValueChange={(value) => {
            update({ channel: MESSAGE_CHANNEL_VALUES.find((channel) => channel === value) });
          }}
          options={[
            { value: '', label: t(m.any.channel) },
            ...MESSAGE_CHANNEL_VALUES.map((channel) => ({
              value: channel,
              label: t(m.channel[channel]),
            })),
          ]}
        />
        <Select
          aria-label={t(m.filter.source)}
          className="w-52!"
          value={search.source_type ?? ''}
          onValueChange={(value) => {
            update({ source_type: MESSAGE_SOURCE_TYPE_VALUES.find((source) => source === value) });
          }}
          options={[
            { value: '', label: t(m.any.source) },
            ...MESSAGE_SOURCE_TYPE_VALUES.map((source) => ({
              value: source,
              label: t(m.source[source]),
            })),
          ]}
        />
        <Select
          aria-label={t(m.filter.dropReason)}
          className="w-56!"
          value={search.drop_reason ?? ''}
          onValueChange={(value) => {
            update({
              drop_reason: MESSAGE_DROP_REASON_VALUES.find((reason) => reason === value),
            });
          }}
          options={[
            { value: '', label: t(m.any.dropReason) },
            ...MESSAGE_DROP_REASON_VALUES.map((reason) => ({
              value: reason,
              label: t(DROP_REASON_TEXTS[reason]),
            })),
          ]}
        />
        {technical ? (
          <Input
            key={`customer-${search.customer_id ?? ''}`}
            aria-label={t(m.person)}
            placeholder={t(m.person)}
            className="w-52!"
            defaultValue={search.customer_id ?? ''}
            onBlur={(event) => {
              if (event.target.value !== (search.customer_id ?? ''))
                update({ customer_id: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') update({ customer_id: event.currentTarget.value });
            }}
          />
        ) : null}
        {filtered ? (
          <Button
            variant="ghost"
            onClick={() => {
              void navigate({ search: search.range ? { range: search.range } : {}, replace: true });
            }}
          >
            {t(m.clearFilters)}
          </Button>
        ) : null}
      </form>

      <div className="min-h-0 flex-1 overflow-auto">
        {query.isError ? (
          <div className="p-4">
            <ErrorPanel
              error={query.error}
              onRetry={() => {
                void query.refetch();
              }}
            />
          </div>
        ) : query.isPending ? (
          <p role="status" className="text-muted-fg p-4 text-sm">
            {t(m.loading)}
          </p>
        ) : messages.length === 0 ? (
          <EmptyPanel title={t(m.empty)} body={t(m.emptyBody)} />
        ) : (
          <>
            <table aria-label={t(m.tableLabel)} className="w-full min-w-[56rem] text-left text-sm">
              <thead className="text-muted-fg border-border border-b text-xs">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.time)}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.recipient)}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.channel)}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.subject)}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.source)}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t(m.columns.status)}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t(m.columns.engagement)}
                  </th>
                </tr>
              </thead>
              <tbody>
                {messages.map((message) => {
                  const badge = (
                    <StatusBadge tone={STATUS_TONE[message.status]}>
                      {t(m.status[message.status])}
                    </StatusBadge>
                  );
                  return (
                    <tr
                      key={message.id}
                      className={
                        search.message === message.id
                          ? 'border-border glow-selected border-b'
                          : 'border-border hover:bg-subtle border-b'
                      }
                    >
                      <td className="num px-3 py-1.5 whitespace-nowrap">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t(m.open, { time: format.dateTime(message.created_at) })}
                          onClick={() => {
                            update({ message: message.id });
                          }}
                        >
                          {format.dateTime(message.created_at)}
                        </Button>
                      </td>
                      <td className="num px-3 py-1.5">{message.to_address ?? ''}</td>
                      <td className="px-3 py-1.5">{t(m.channel[message.channel])}</td>
                      <td className="max-w-80 truncate px-3 py-1.5">
                        {message.subject ?? <span className="text-muted-fg">{t(m.hidden)}</span>}
                        {message.is_test ? (
                          <StatusBadge tone="neutral" className="ml-2">
                            {t(m.test)}
                          </StatusBadge>
                        ) : null}
                      </td>
                      <td className="px-3 py-1.5">
                        <span>{t(m.source[message.source_type])}</span>
                        {technical ? (
                          <code className="text-muted-fg ml-1 text-xs">{sourceOf(message)}</code>
                        ) : null}
                      </td>
                      <td className="px-3 py-1.5">
                        {badge}
                        {message.drop_reason ? (
                          <span className="text-muted-fg ml-2 text-xs">
                            {t(DROP_REASON_TEXTS[message.drop_reason])}
                          </span>
                        ) : null}
                      </td>
                      <td className="num px-3 py-1.5 text-right">
                        {t(m.engagement, {
                          opens: format.number(message.open_count),
                          clicks: format.number(message.click_count),
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div ref={sentinel} className="flex justify-center p-3">
              {hasNextPage ? (
                <Button
                  disabled={isFetchingNextPage}
                  onClick={() => {
                    void fetchNextPage();
                  }}
                >
                  {t(m.loadMore)}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>

      <MessageDrawer
        client={api}
        environmentId={environmentId}
        id={search.message}
        canResend={canResend}
        technical={technical}
        onClose={() => {
          update({ message: undefined });
        }}
      />
    </>
  );
}
