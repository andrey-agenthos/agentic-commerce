import type { EnvironmentType } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader } from '../../../shared/ui';
import { switchTargetsQuery } from '../../dashboard';
import { EnvironmentTypePill } from '../components/environment-type-pill';
import { orgLayoutMessages } from '../layout-messages';

const orgRoute = getRouteApi('/o/$orgSlug');
const TYPE_ORDER: Record<EnvironmentType, number> = {
  production: 0,
  staging: 1,
  development: 2,
  sandbox: 3,
};

/** `/o/{org}/stores`: every store of the organization with its environments (F25 12.1). */
export function StoresPage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug } = orgRoute.useParams();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  const organization = targets.organizations.find((item) => item.slug === orgSlug);
  const stores = targets.stores.filter((store) => store.organization_id === organization?.id);
  const messages = orgLayoutMessages.stores;

  return (
    <>
      <PageHeader
        title={t(orgLayoutMessages.pages.stores)}
        actions={
          <Button asChild variant="primary">
            <a
              href={`/o/${orgSlug}/stores/new`}
              onClick={(event) => {
                event.preventDefault();
                void router.navigate({ href: `/o/${orgSlug}/stores/new` });
              }}
            >
              {t(orgLayoutMessages.createStore)}
            </a>
          </Button>
        }
      />
      {stores.length === 0 ? (
        <p className="text-muted-fg p-4 text-sm">{t(messages.empty)}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-muted-fg border-border border-b text-xs">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                {t(messages.colStore)}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t(messages.colRegion)}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t(messages.colEnvironments)}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t(messages.colProduction)}
              </th>
            </tr>
          </thead>
          <tbody>
            {stores.map((store) => {
              const environments = targets.environments
                .filter((environment) => environment.store_id === store.id)
                .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
              const production = environments.find(
                (environment) => environment.type === 'production',
              );
              return (
                <tr key={store.id} className="border-border border-b">
                  <th scope="row" className="px-4 py-3 font-medium">
                    <a
                      href={`/o/${orgSlug}/stores/${store.slug}`}
                      onClick={(event) => {
                        event.preventDefault();
                        void router.navigate({ href: `/o/${orgSlug}/stores/${store.slug}` });
                      }}
                      className="hover:underline"
                    >
                      {store.name}
                    </a>
                  </th>
                  <td className="num px-4 py-3 uppercase">{environments[0]?.region ?? ''}</td>
                  <td className="px-4 py-3">
                    <ul className="flex flex-wrap gap-1">
                      {environments.map((environment) => (
                        <li key={environment.id}>
                          <EnvironmentTypePill type={environment.type} />
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-4 py-3">
                    {production ? statusLabel(production.status, t) : t(messages.noProduction)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

export function statusLabel(status: string, t: ReturnType<typeof useT>): string {
  const message = orgLayoutMessages.detail.status[status];
  return t(message ?? orgLayoutMessages.detail.statusOther);
}
