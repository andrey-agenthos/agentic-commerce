import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { defaultEnvironment, switchTargetsQuery } from '../../features/dashboard';
import { useT } from '../../shared/i18n';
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
    <div className="p-6">
      <h1 className="text-xl font-semibold">{t(shellMessages.organizationStores)}</h1>
      <ul className="mt-4 flex flex-col gap-2">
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
    </div>
  );
}
