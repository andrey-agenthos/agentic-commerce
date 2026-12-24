import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { AllReviewsTab } from '../components/all-reviews-tab';
import { QueueTab } from '../components/queue-tab';
import { ReportsTab } from '../components/reports-tab';
import type { ReviewPermissions } from '../components/review-panel';
import { SettingsTab } from '../components/settings-tab';
import { reviewsMessages as m } from '../lib/messages';
import { REVIEW_TABS, type ReviewTab, type ReviewsSearch } from '../lib/search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/reviews');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F14 §12.6–12.8, §12.10: the moderation queue, all reviews, reports and the review settings. */
export function ReviewsPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const permissions: ReviewPermissions = {
    moderate: can(dashboard.permissions, 'reviews:moderate'),
    write: can(dashboard.permissions, 'reviews:write'),
    delete: can(dashboard.permissions, 'reviews:delete'),
  };
  const tab: ReviewTab = search.tab ?? 'queue';
  const onSearch = (patch: Partial<ReviewsSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  };

  return (
    <>
      <PageHeader title={t(m.title)}>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            // A tab starts with its own filters.
            void navigate({ search: next === 'queue' ? {} : { tab: next as ReviewTab } });
          }}
        >
          <TabsList>
            {REVIEW_TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(m.tab[value])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="flex flex-col gap-4 p-6">
        {tab === 'queue' ? (
          <QueueTab
            environmentId={environmentId}
            search={search}
            onSearch={onSearch}
            permissions={permissions}
          />
        ) : null}
        {tab === 'all' ? (
          <AllReviewsTab
            environmentId={environmentId}
            search={search}
            onSearch={onSearch}
            permissions={permissions}
          />
        ) : null}
        {tab === 'reports' ? (
          <ReportsTab
            environmentId={environmentId}
            search={search}
            onSearch={onSearch}
            canModerate={permissions.moderate}
          />
        ) : null}
        {tab === 'settings' ? (
          <SettingsTab
            environmentId={environmentId}
            canConfigure={can(dashboard.permissions, 'reviews:configure')}
          />
        ) : null}
      </div>
    </>
  );
}
