import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useSuspenseQuery } from '@tanstack/react-query';
import { AudiencesTab } from '../../audiences';
import { AutomationsTab, RecipeSetup } from '../../automations';
import { can, dashboardContextQuery } from '../../dashboard';
import { useNamespaces, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { EmptyPanel, PageHeader, Switch, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { CAMPAIGN_TABS } from '../lib/tabs';
import { campaignsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/');

/** F19 §12.0.3 *Marketing › Campaigns*: Automations, One-time emails and Audiences. */
export function CampaignsPage() {
  const t = useT();
  const router = useRouter();
  useNamespaces(['campaigns']);
  const navigate = route.useNavigate();
  const { environmentId } = route.useRouteContext();
  const { tab, audience, recipe } = route.useSearch();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const params = route.useParams();
  const openAutomation = (journeyId: string) => {
    void router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId',
      params: { ...params, journeyId },
    });
  };
  const granted = (permission: string) => can(dashboard.permissions, permission);
  const automationPermissions = {
    write: granted('automations:write'),
    publish: granted('automations:publish'),
    templates: granted('templates:write'),
  };
  const [technical, setTechnical] = useTechnicalDetails(api, environmentId);

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <label className="text-muted-fg flex items-center gap-2 text-xs">
            <Switch checked={technical} onCheckedChange={setTechnical} />
            {t(m.technicalDetails)}
          </label>
        }
      >
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = CAMPAIGN_TABS.find((name) => name === value) ?? 'automations';
            void navigate({ search: { tab: next } });
          }}
        >
          <TabsList>
            {CAMPAIGN_TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
        {tab === 'automations' && granted('automations:read') && recipe === undefined ? (
          <AutomationsTab
            client={api}
            environmentId={environmentId}
            permissions={automationPermissions}
            onSetup={(key) => {
              void navigate({ search: { tab: 'automations', recipe: key } });
            }}
            onOpen={openAutomation}
          />
        ) : null}
        {tab === 'automations' && granted('automations:read') && recipe !== undefined ? (
          <RecipeSetup
            client={api}
            environmentId={environmentId}
            recipe={recipe}
            permissions={{
              ...automationPermissions,
              discounts: granted('discounts:read'),
              checkoutSettings: granted('checkouts:configure'),
            }}
            onBack={() => {
              void navigate({ search: { tab: 'automations' } });
            }}
            onOpen={openAutomation}
          />
        ) : null}
        {tab === 'one_time' ? <EmptyPanel title={t(m.oneTimeSoon)} /> : null}
        {tab === 'audiences' && can(dashboard.permissions, 'segments:read') ? (
          <AudiencesTab
            client={api}
            environmentId={environmentId}
            currencies={[...new Set(dashboard.channels.map((channel) => channel.currency))]}
            languages={dashboard.content_locales}
            permissions={{
              write: can(dashboard.permissions, 'segments:write'),
              delete: can(dashboard.permissions, 'segments:delete'),
            }}
            technical={technical}
            selected={audience}
            onSelect={(next) => {
              void navigate({
                search:
                  next === undefined ? { tab: 'audiences' } : { tab: 'audiences', audience: next },
              });
            }}
          />
        ) : null}
      </div>
    </>
  );
}
