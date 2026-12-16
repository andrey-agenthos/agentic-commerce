import { useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { dateInZone } from '../../../shared/inputs';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger, Tooltip } from '../../../shared/ui';
import { promotionCalendarQuery } from '../api/queries';
import { barsOf, periodOf, shiftPeriod } from '../lib/calendar';
import { builderMessages as b } from '../lib/builder-messages';
import { discountsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/promotions/calendar');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const CONFLICT_GLYPH = '⚠';

/** Gantt-style timeline of promotions per week or month (F13 §12.1 calendar toggle). */
export function PromotionsCalendarPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: page } = useSuspenseQuery(promotionCalendarQuery(api, environmentId));
  const timeZone = dashboard.store_settings.timezone;
  const today = dateInZone(new Date(), timeZone);
  const view = search.view ?? 'month';
  const date = search.date ?? today;
  const period = periodOf(view, date);
  const bars = barsOf(page.items, period, timeZone);
  const columns = {
    gridTemplateColumns: `14rem repeat(${String(period.days.length)}, minmax(0, 1fr))`,
  };

  return (
    <>
      <PageHeader
        title={t(b.calendar.title)}
        actions={
          <Button asChild>
            <Link to="/$orgSlug/$storeSlug/$envSlug/promotions" params={params} search={{}}>
              {t(b.calendar.list)}
            </Link>
          </Button>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => {
              void navigate({ search: { view, date: shiftPeriod(view, date, -1) } });
            }}
          >
            {t(b.calendar.previous)}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              void navigate({ search: { view } });
            }}
          >
            {t(b.calendar.today)}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              void navigate({ search: { view, date: shiftPeriod(view, date, 1) } });
            }}
          >
            {t(b.calendar.next)}
          </Button>
          <span className="num text-sm font-medium">
            {t(b.calendar.range, {
              start: format.date(`${period.days[0] ?? date}T12:00:00Z`),
              end: format.date(`${period.days[period.days.length - 1] ?? date}T12:00:00Z`),
            })}
          </span>
          <Tabs
            value={view}
            className="ml-auto"
            onValueChange={(next) => {
              void navigate({ search: { view: next === 'week' ? 'week' : 'month', date } });
            }}
          >
            <TabsList>
              <TabsTrigger value="week">{t(b.calendar.week)}</TabsTrigger>
              <TabsTrigger value="month">{t(b.calendar.month)}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div
          role="table"
          aria-label={t(b.calendar.title)}
          className="border-border overflow-x-auto rounded-md border text-xs"
        >
          <div role="row" className="border-border bg-panel grid border-b" style={columns}>
            <span role="columnheader" className="p-2 font-medium">
              {t(m.columns.name)}
            </span>
            {period.days.map((day) => (
              <span
                key={day}
                role="columnheader"
                className={`num border-border border-l p-1 text-center ${day === today ? 'font-semibold' : 'text-muted-fg'}`}
              >
                {day.slice(8)}
              </span>
            ))}
          </div>
          {bars.length === 0 ? (
            <p className="text-muted-fg p-4 text-sm">{t(b.calendar.empty)}</p>
          ) : (
            bars.map((bar) => (
              <div
                key={bar.promotion.id}
                role="row"
                className="border-border grid items-center border-b last:border-b-0"
                style={columns}
              >
                <span role="rowheader" className="flex items-center gap-1 truncate p-2">
                  <Link
                    to="/$orgSlug/$storeSlug/$envSlug/promotions/$promotionId"
                    params={{ ...params, promotionId: bar.promotion.id }}
                    className="truncate hover:underline"
                  >
                    {bar.promotion.name}
                  </Link>
                  {bar.conflict ? (
                    <Tooltip content={t(b.calendar.overlap)}>
                      <span role="img" aria-label={t(b.calendar.overlap)} className="text-warn-fg">
                        {CONFLICT_GLYPH}
                      </span>
                    </Tooltip>
                  ) : null}
                </span>
                <span
                  role="cell"
                  aria-label={t(m.statuses[bar.promotion.status as keyof typeof m.statuses])}
                  className={`bg-inverse-bg my-2 h-4 rounded ${bar.promotion.status === 'active' ? '' : 'opacity-40'} ${bar.openEnded ? 'rounded-r-none' : ''}`}
                  style={{ gridColumn: `${String(bar.from + 2)} / ${String(bar.to + 3)}` }}
                />
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
