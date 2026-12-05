import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { defaultEnvironment, switchTargetsQuery } from '../../features/dashboard';
import { useT } from '../../shared/i18n';
import { PageHeader } from '../../shared/ui';
import { shellMessages } from '../messages';

const orgRoute = getRouteApi('/o/$orgSlug/');

/** Org dashboard home: the stores of the organization, each opening its default environment. */
export function OrgHomePage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug } = orgRoute.useParams();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  const organization = targets.organizations.find((item) => item.slug === orgSlug);
  const stores = targets.stores.filter((store) => store.organization_id === organization?.id);

  return (
    <>
      <PageHeader title={t(shellMessages.organizationStores)} />
      <ul className="flex flex-col gap-1 p-4">
        {stores.map((store) => {
          const environment = defaultEnvironment(targets, store.id);
          return (
            <li key={store.id}>
              {environment ? (
                <Link
                  to="/$orgSlug/$storeSlug/$envSlug"
                  params={{ orgSlug, storeSlug: store.slug, envSlug: environment.slug }}
                  className="text-accent-fg underline"
                >
                  {store.name}
                </Link>
              ) : (
                store.name
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
