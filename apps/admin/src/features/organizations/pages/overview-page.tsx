import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { switchTargetsQuery } from '../../dashboard';
import { EnvironmentTypePill } from '../components/environment-type-pill';
import { orgLayoutMessages } from '../layout-messages';

const orgRoute = getRouteApi('/o/$orgSlug/');

const CARDS: readonly {
  key: string;
  title: MessageDescriptor;
  body: MessageDescriptor;
  path: string;
}[] = [
  {
    key: 'usage',
    title: orgLayoutMessages.overview.usage,
    body: orgLayoutMessages.overview.usageBody,
    path: '/billing/usage',
  },
  {
    key: 'plan',
    title: orgLayoutMessages.overview.plan,
    body: orgLayoutMessages.overview.planBody,
    path: '/billing',
  },
  {
    key: 'team',
    title: orgLayoutMessages.overview.team,
    body: orgLayoutMessages.overview.teamBody,
    path: '/members',
  },
  {
    key: 'security',
    title: orgLayoutMessages.overview.security,
    body: orgLayoutMessages.overview.securityBody,
    path: '/security/sso',
  },
  {
    key: 'activity',
    title: orgLayoutMessages.overview.activity,
    body: orgLayoutMessages.overview.activityBody,
    path: '/audit-log',
  },
];

/** `/o/{org}`: the stores with their environments, and the entry cards of the other sections (F25 12.1). */
export function OrganizationOverviewPage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug } = orgRoute.useParams();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  const organization = targets.organizations.find((item) => item.slug === orgSlug);
  const stores = targets.stores.filter((store) => store.organization_id === organization?.id);
  const go = (href: string) => (event: { preventDefault: () => void }) => {
    event.preventDefault();
    void router.navigate({ href });
  };

  return (
    <>
      <PageHeader title={organization?.name ?? orgSlug} />
      <div className="flex flex-col gap-6 p-4">
        <section aria-labelledby="org-overview-stores">
          <h2 id="org-overview-stores" className="mb-2 text-sm font-semibold">
            {t(orgLayoutMessages.overview.stores)}
          </h2>
          {stores.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(orgLayoutMessages.stores.empty)}</p>
          ) : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {stores.map((store) => {
                const environments = targets.environments.filter(
                  (environment) => environment.store_id === store.id,
                );
                return (
                  <li key={store.id} className="border-border bg-panel rounded-lg border p-3">
                    <a
                      href={`/o/${orgSlug}/stores/${store.slug}`}
                      onClick={go(`/o/${orgSlug}/stores/${store.slug}`)}
                      className="font-medium hover:underline"
                    >
                      {store.name}
                    </a>
                    <p className="text-muted-fg mt-0.5 text-xs">
                      {t(orgLayoutMessages.overview.storeSummary, { count: environments.length })}
                    </p>
                    <ul className="mt-2 flex flex-col gap-1">
                      {environments.map((environment) => (
                        <li key={environment.id} className="flex items-center gap-2 text-sm">
                          <EnvironmentTypePill type={environment.type} />
                          <a
                            href={`/${orgSlug}/${store.slug}/${environment.slug}`}
                            onClick={go(`/${orgSlug}/${store.slug}/${environment.slug}`)}
                            aria-label={t(orgLayoutMessages.detail.openNamed, {
                              name: `${store.name} · ${environment.name}`,
                            })}
                            className="text-accent-fg ml-auto underline"
                          >
                            {t(orgLayoutMessages.detail.open)}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {CARDS.map((card) => (
            <a
              key={card.key}
              href={`/o/${orgSlug}${card.path}`}
              onClick={go(`/o/${orgSlug}${card.path}`)}
              className="border-border bg-panel hover:bg-subtle block rounded-lg border p-3"
            >
              <h2 className="text-sm font-semibold">{t(card.title)}</h2>
              <p className="text-muted-fg mt-1 text-xs">{t(card.body)}</p>
            </a>
          ))}
        </section>
      </div>
    </>
  );
}
