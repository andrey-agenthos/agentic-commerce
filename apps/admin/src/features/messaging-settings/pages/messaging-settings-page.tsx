import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { ProvidersTab } from '../components/providers-tab';
import { SendersTab } from '../components/senders-tab';
import { messagingMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/messaging');
const TABS = ['providers', 'senders'] as const;

/** F19 §12.14 Settings › Messaging: Providers and Sender identities & domains (F19.7). */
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

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              onClick={() => {
                setAdding(true);
              }}
            >
              {t(search.tab === 'senders' ? m.senders.add : m.providers.add)}
            </Button>
          ) : null
        }
      >
        <Tabs
          value={search.tab}
          onValueChange={(value) => {
            setAdding(false);
            void navigate({ search: { tab: value === 'senders' ? 'senders' : 'providers' } });
          }}
        >
          <TabsList>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {search.tab === 'senders' ? (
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
    </>
  );
}
