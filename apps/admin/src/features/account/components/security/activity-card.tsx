import { securityEventsInfiniteOptions } from '@commerce/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, StatusBadge, type StatusTone } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { EVENT_MESSAGES } from '../../lib/event-types';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';

const m = securityMessages;
const TONE: Record<'info' | 'warning' | 'critical', StatusTone> = {
  info: 'neutral',
  warning: 'warn',
  critical: 'bad',
};
const PAGE_SIZE = 20;

/** Section 6 of the Security tab (F01 §12.8): the user's own security events, newest first. */
export function ActivityCard() {
  const t = useT();
  const format = useFormat();
  const api = useAccountApi();
  const query = useInfiniteQuery(securityEventsInfiniteOptions(api, { first: PAGE_SIZE }));
  const events = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section
      aria-labelledby="sec-activity"
      className="border-border flex flex-col gap-3 rounded-lg border p-4"
    >
      <h2 id="sec-activity" className="text-sm font-semibold">
        {t(m.activity.title)}
      </h2>
      {query.isError ? <ErrorLine error={query.error} /> : null}
      {query.isSuccess && events.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.activity.empty)}</p>
      ) : null}
      <ul className="flex flex-col">
        {events.map((event) => {
          const place = [event.city, event.country].filter(Boolean).join(', ');
          const where = [event.browser, place || event.ip_masked].filter(Boolean).join(' · ');
          return (
            <li
              key={event.id}
              className="border-border flex items-center gap-3 border-t py-2 text-sm first:border-t-0"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2 font-medium">
                  {t(EVENT_MESSAGES[event.type] ?? m.activity.unknown)}
                  {event.severity === 'info' ? null : (
                    <StatusBadge tone={TONE[event.severity]}>
                      {t(event.severity === 'critical' ? m.activity.critical : m.activity.warning)}
                    </StatusBadge>
                  )}
                  {event.outcome === 'failure' ? (
                    <StatusBadge tone="bad">{t(m.activity.failure)}</StatusBadge>
                  ) : null}
                </span>
                {where ? <span className="text-muted-fg text-xs">{where}</span> : null}
              </div>
              <time dateTime={event.occurred_at} className="text-muted-fg text-xs">
                {format.dateTime(event.occurred_at)}
              </time>
            </li>
          );
        })}
      </ul>
      {query.hasNextPage ? (
        <div>
          <Button
            disabled={query.isFetchingNextPage}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(m.common.loadMore)}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
