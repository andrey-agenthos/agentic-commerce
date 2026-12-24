import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { DataTablePage } from '../../../shared/list';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { LimitsTab } from '../components/limits-tab';
import { PreferencesTab } from '../components/preferences-tab';
import { ProvidersTab } from '../components/providers-tab';
import { QuietHoursTab } from '../components/quiet-hours-tab';
import { SendersTab } from '../components/senders-tab';
import { TopicsTab } from '../components/topics-tab';
import { messagingMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/messaging');
const TABS = ['providers', 'senders', 'topics', 'preferences', 'limits', 'quiet'] as const;
const ADD = {
  providers: m.providers.add,
  senders: m.senders.add,
  topics: m.topics.add,
  limits: m.limits.add,
  preferences: null,
  quiet: null,
} as const;

/**
 * F19 §12.14 Settings › Messaging: Providers and Sender identities & domains (F19.7), Topics &
 * preference center (F19.8), Limits and quiet hours (F19.35).
 */
export function MessagingSettingsPage() {
  const t = useT();
  const router = useRouter();
  const navigate = route.useNavigate();
  const { environmentId } = route.useRouteContext();
  const search = route.useSearch();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const writable = can(dashboard.permissions, 'messages:configure');
  const canListConnections = can(dashboard.permissions, 'integrations:read');
  const [adding, setAdding] = useState(false);
  const add = ADD[search.tab];

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          writable && add ? (
            <Button
              variant="primary"
              onClick={() => {
                setAdding(true);
              }}
            >
              {t(add)}
            </Button>
          ) : null
        }
      >
        <Tabs
          value={search.tab}
          onValueChange={(value) => {
            setAdding(false);
            const tab = TABS.find((name) => name === value) ?? 'providers';
            void navigate({ search: { tab } });
          }}
        >
          <TabsList aria-label={t(m.title)}>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {search.tab === 'preferences' || search.tab === 'quiet' ? (
        <div className="bg-canvas min-h-0 flex-1 overflow-y-auto">
          {search.tab === 'quiet' ? (
            <QuietHoursTab client={api} environmentId={environmentId} writable={writable} />
          ) : (
            <PreferencesTab client={api} environmentId={environmentId} writable={writable} />
          )}
        </div>
      ) : search.tab === 'limits' ? (
        <LimitsTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          adding={adding}
          onAdding={setAdding}
        />
      ) : search.tab === 'topics' ? (
        <TopicsTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          adding={adding}
          onAdding={setAdding}
        />
      ) : search.tab === 'senders' ? (
        <SendersTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          adding={adding}
          onAdding={setAdding}
          selected={search.sender}
          onSelect={(id) => {
            void navigate({ search: (previous) => ({ ...previous, sender: id }) });
          }}
        />
      ) : (
        <ProvidersTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          canListConnections={canListConnections}
          adding={adding}
          onAdding={setAdding}
        />
      )}
    </DataTablePage>
  );
}
