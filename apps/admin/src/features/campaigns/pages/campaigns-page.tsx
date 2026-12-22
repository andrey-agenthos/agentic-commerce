import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { EmptyPanel, PageHeader, Switch, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { CAMPAIGN_TABS } from '../lib/tabs';
import { campaignsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/');

/** F19 §12.0.3 *Marketing › Campaigns*: Automations, One-time emails and Audiences. */
export function CampaignsPage() {
  const t = useT();
  const router = useRouter();
  const navigate = route.useNavigate();
  const { environmentId } = route.useRouteContext();
  const { tab } = route.useSearch();
  const { api } = router.options.context;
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
        {tab === 'automations' ? <EmptyPanel title={t(m.automationsSoon)} /> : null}
        {tab === 'one_time' ? <EmptyPanel title={t(m.oneTimeSoon)} /> : null}
      </div>
    </>
  );
}
