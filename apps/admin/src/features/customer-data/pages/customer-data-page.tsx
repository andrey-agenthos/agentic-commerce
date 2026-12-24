import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { DataTablePage } from '../../../shared/list';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { AttributesTab } from '../components/attributes-tab';
import { EventsTab } from '../components/events-tab';
import { customerDataMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/customer-data');
const TABS = ['attributes', 'events'] as const;

/** F19 §12.19 Settings › Customer data: Attributes and Events (F19.1). */
export function CustomerDataPage() {
  const t = useT();
  const router = useRouter();
  const navigate = route.useNavigate();
  const { environmentId } = route.useRouteContext();
  const search = route.useSearch();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const writable = can(dashboard.permissions, 'automations:write');
  const [editing, setEditing] = useState<string | null>(null);
  const [creatingEvent, setCreatingEvent] = useState(false);

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              onClick={() => {
                if (search.tab === 'events') setCreatingEvent(true);
                else setEditing('new');
              }}
            >
              {t(search.tab === 'events' ? m.events.create : m.attributes.create)}
            </Button>
          ) : null
        }
      >
        <Tabs
          value={search.tab}
          onValueChange={(value) => {
            void navigate({ search: { tab: value === 'events' ? 'events' : 'attributes' } });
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
      {search.tab === 'events' ? (
        <EventsTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          filter={{ kind: search.kind, search: search.q }}
          onFilter={(filter) => {
            void navigate({
              search: (previous) => ({ ...previous, kind: filter.kind, q: filter.search }),
              replace: true,
            });
          }}
          creating={creatingEvent}
          onCreating={setCreatingEvent}
        />
      ) : (
        <AttributesTab
          client={api}
          environmentId={environmentId}
          writable={writable}
          editing={editing}
          onEdit={setEditing}
        />
      )}
    </DataTablePage>
  );
}
