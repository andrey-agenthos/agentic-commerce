import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { JobsTab } from '../components/jobs-tab';
import { RulesTab } from '../components/rules-tab';
import { ruleMessages as m } from '../lib/rule-messages';
import { RULE_TABS, type RuleTab, type RulesSearch } from '../lib/rule-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F11 §12.4: the relation rules and the merchandising jobs that run them. */
export function RulesPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const permissions = {
    write: can(dashboard.permissions, 'merchandising:write'),
    delete: can(dashboard.permissions, 'merchandising:delete'),
  };
  const tab: RuleTab = search.tab ?? 'rules';
  const onSearch = (patch: Partial<RulesSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          permissions.write ? (
            <Button variant="primary" asChild>
              <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new" params={params}>
                {t(m.create)}
              </Link>
            </Button>
          ) : undefined
        }
      >
        <Tabs
          value={tab}
          onValueChange={(next) => {
            // A tab starts with its own filters.
            void navigate({ search: next === 'rules' ? {} : { tab: next as RuleTab } });
          }}
        >
          <TabsList>
            {RULE_TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(m.tab[value])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="flex flex-col gap-4 p-6">
        {tab === 'rules' ? (
          <RulesTab
            environmentId={environmentId}
            params={params}
            search={search}
            onSearch={onSearch}
            permissions={permissions}
          />
        ) : (
          <JobsTab
            environmentId={environmentId}
            search={search}
            onSearch={onSearch}
            canWrite={permissions.write}
          />
        )}
      </div>
    </>
  );
}
