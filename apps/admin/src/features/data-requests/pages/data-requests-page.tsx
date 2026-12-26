import type { GdprRequest } from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { itemHandlers, ListPage, type ListSearch } from '../../../shared/list';
import { can, dashboardContextQuery } from '../../dashboard';
import { lateDataRequestsQuery } from '../api/queries';
import { DataRequestDialog } from '../components/data-request-dialog';
import { DataRequestSheet } from '../components/data-request-sheet';
import { dataRequestsList } from '../lib/list';
import { dataRequestMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/customers/gdpr-requests');

/** §12.5: five days before the month in which a request must be answered ends. */
const LATE_MS = 25 * 86_400_000;

/** Customers › GDPR requests (F14 §12.5). */
export function DataRequestsPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canExport = can(dashboard.permissions, 'customers:export');
  const canErase = can(dashboard.permissions, 'customers:erase');
  const types: GdprRequest['type'][] = [
    ...(canExport ? (['export'] as const) : []),
    ...(canErase ? (['erasure'] as const) : []),
  ];
  const [lateBefore] = useState(() => new Date(Date.now() - LATE_MS).toISOString());
  const late = useQuery(lateDataRequestsQuery(client, lateBefore)).data?.total_count ?? 0;
  const change = (patch: Partial<ListSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  };
  const items = itemHandlers(search.item, change);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {late > 0 ? (
        <p role="status" className="bg-warn-bg text-warn-fg shrink-0 px-4 py-2 text-sm">
          {t(m.late, { count: late })}
        </p>
      ) : null}
      <div className="min-h-0 flex-1">
        <ListPage
          definition={dataRequestsList}
          search={search}
          onSearchChange={change}
          environmentId={environmentId}
          environmentType={dashboard.environment.type}
          base={`/${orgSlug}/${storeSlug}/${envSlug}`}
          formatting={{
            locale: dashboard.i18n.formatting_locale,
            timeZone: dashboard.store_settings.timezone,
          }}
          onOpen={(href) => {
            const id = new URL(href, window.location.origin).searchParams.get('item');
            if (id !== null) items.onOpenItem(id);
          }}
        />
      </div>
      {search.item === 'new' && types.length > 0 ? (
        <DataRequestDialog
          client={client}
          types={types}
          onClose={items.onClose}
          onCreated={(request) => {
            items.onOpenItem(request.id);
          }}
        />
      ) : null}
      {search.item !== undefined && search.item !== 'new' ? (
        <DataRequestSheet
          key={search.item}
          client={client}
          id={search.item}
          canExport={canExport}
          canErase={canErase}
          onClose={items.onClose}
        />
      ) : null}
    </div>
  );
}
