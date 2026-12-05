import { useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { switchTargetsQuery } from '../../dashboard';
import { EnvironmentTypePill } from '../components/environment-type-pill';
import { orgLayoutMessages } from '../layout-messages';
import { statusLabel } from './stores-page';

const route = getRouteApi('/o/$orgSlug/stores/$storeSlug');

/** `/o/{org}/stores/{store}`: environments of one store, and the tabs F02 fills in (F25 12.1). */
export function StoreDetailPage() {
  const t = useT();
  const router = useRouter();
  const [tab, setTab] = useState('environments');
  const { orgSlug, storeSlug } = route.useParams();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  const organization = targets.organizations.find((item) => item.slug === orgSlug);
  const store = targets.stores.find(
    (item) => item.slug === storeSlug && item.organization_id === organization?.id,
  );
  const messages = orgLayoutMessages.detail;
  if (!store) {
    return (
      <>
        <PageHeader title={t(orgLayoutMessages.pages.storeDetail)} />
        <p role="alert" className="text-muted-fg p-4 text-sm">
          {t(messages.notFound)}
        </p>
      </>
    );
  }
  const environments = targets.environments.filter(
    (environment) => environment.store_id === store.id,
  );
  const heading = (label: typeof messages.colName) => (
    <th scope="col" className="px-4 py-2 font-medium">
      {t(label)}
    </th>
  );

  return (
    <>
      <PageHeader title={store.name} />
      <div className="px-4 pt-3">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label={t(orgLayoutMessages.tabsLabel)}>
            <TabsTrigger value="environments">{t(messages.environments)}</TabsTrigger>
            <TabsTrigger value="domains">{t(messages.domains)}</TabsTrigger>
            <TabsTrigger value="snapshots">{t(messages.snapshots)}</TabsTrigger>
            <TabsTrigger value="settings">{t(messages.settings)}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === 'environments' ? (
          <table className="w-full text-left text-sm">
            <thead className="text-muted-fg border-border border-b text-xs">
              <tr>
                {heading(messages.colName)}
                {heading(messages.colType)}
                {heading(messages.colSlug)}
                {heading(messages.colRegion)}
                {heading(messages.colStatus)}
                <td />
              </tr>
            </thead>
            <tbody>
              {environments.map((environment) => (
                <tr
                  key={environment.id}
                  id={`env-${environment.slug}`}
                  className="border-border target:bg-subtle border-b"
                >
                  <th scope="row" className="px-4 py-3 font-medium">
                    {environment.name}
                  </th>
                  <td className="px-4 py-3">
                    <EnvironmentTypePill type={environment.type} />
                  </td>
                  <td className="num px-4 py-3">{environment.slug}</td>
                  <td className="num px-4 py-3 uppercase">{environment.region}</td>
                  <td className="px-4 py-3">{statusLabel(environment.status, t)}</td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      asChild
                      size="sm"
                      variant="ghost"
                      aria-label={t(messages.openNamed, { name: environment.name })}
                    >
                      <a
                        href={`/${orgSlug}/${store.slug}/${environment.slug}`}
                        onClick={(event) => {
                          event.preventDefault();
                          void router.navigate({
                            href: `/${orgSlug}/${store.slug}/${environment.slug}`,
                          });
                        }}
                      >
                        {t(messages.open)}
                      </a>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-muted-fg py-4 text-sm">
            {t(orgLayoutMessages.placeholder, { owner: 'F02' })}
          </p>
        )}
      </div>
    </>
  );
}
