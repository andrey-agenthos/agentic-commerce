import { useSuspenseQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  useThemePreference,
  type ThemePreference,
} from '../../../shared/hooks/use-theme-preference';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader, RadioGroup, RadioGroupItem, SurfaceCanvas } from '../../../shared/ui';
import { switchTargetsQuery } from '../../dashboard';
import { myOrganizationsQuery } from '../../organizations';
import { accountMessages } from '../messages';

function AccountPlaceholder({ title }: { title: MessageDescriptor }) {
  const t = useT();
  return (
    <>
      <PageHeader title={t(title)} />
      <p className="text-muted-fg p-4 text-sm">
        {t(accountMessages.placeholder, { owner: 'F01' })}
      </p>
    </>
  );
}

// Personal access tokens are F04's screen; its route and frame exist here.
export function TokensPage() {
  return <AccountPlaceholder title={accountMessages.sections.tokens} />;
}

/** The organizations of the user, each opening its dashboard. */
export function AccountOrganizationsPage() {
  const t = useT();
  const router = useRouter();
  const { data } = useSuspenseQuery(myOrganizationsQuery(router.options.context.api));
  return (
    <>
      <PageHeader title={t(accountMessages.sections.organizations)} />
      {data.items.length === 0 ? (
        <p className="text-muted-fg p-4 text-sm">{t(accountMessages.organizations.empty)}</p>
      ) : (
        <ul className="flex flex-col gap-1 p-4">
          {data.items.map(({ organization, membership_status }) => (
            <li key={organization.id} className="flex items-center gap-3 text-sm">
              {membership_status === 'active' ? (
                <a
                  href={`/o/${organization.slug}`}
                  aria-label={t(accountMessages.organizations.open, { name: organization.name })}
                  onClick={(event) => {
                    event.preventDefault();
                    void router.navigate({ href: `/o/${organization.slug}` });
                  }}
                  className="text-accent-fg underline"
                >
                  {organization.name}
                </a>
              ) : (
                <>
                  <span>{organization.name}</span>
                  <span className="text-muted-fg">
                    {t(accountMessages.organizations.suspended)}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Staff alerts live in each environment (F05); this page leads to them. */
export function AccountNotificationsPage() {
  const t = useT();
  const router = useRouter();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  return (
    <SurfaceCanvas>
      <PageHeader title={t(accountMessages.sections.notifications)} />
      <div className="surface-card m-6 flex max-w-3xl flex-col gap-3 p-5 text-sm">
        <p className="text-muted-fg">{t(accountMessages.notificationsBody)}</p>
        <ul className="flex flex-col gap-1">
          {targets.environments.map((environment) => {
            const store = targets.stores.find((item) => item.id === environment.store_id);
            const organization = targets.organizations.find(
              (item) => item.id === store?.organization_id,
            );
            if (!store || !organization) return null;
            const href = `/${organization.slug}/${store.slug}/${environment.slug}/account/notifications`;
            return (
              <li key={environment.id}>
                <a
                  href={href}
                  onClick={(event) => {
                    event.preventDefault();
                    void router.navigate({ href });
                  }}
                  className="text-accent-fg underline"
                >
                  {t(accountMessages.notificationsEnvironment, {
                    store: store.name,
                    environment: environment.name,
                  })}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </SurfaceCanvas>
  );
}

const THEMES: readonly { value: ThemePreference; label: MessageDescriptor }[] = [
  { value: 'system', label: accountMessages.appearance.system },
  { value: 'light', label: accountMessages.appearance.light },
  { value: 'dark', label: accountMessages.appearance.dark },
];

/** Appearance: the theme (more settings arrive with F01: density, reduced motion, shortcuts). */
export function AppearancePage() {
  const t = useT();
  const [theme, setTheme] = useThemePreference();
  return (
    <>
      <PageHeader title={t(accountMessages.sections.appearance)} />
      <fieldset className="flex flex-col gap-2 p-4 text-sm">
        <legend className="mb-1 font-medium">{t(accountMessages.appearance.theme)}</legend>
        <RadioGroup
          value={theme}
          onValueChange={(next) => {
            setTheme(THEMES.find((item) => item.value === next)?.value ?? theme);
          }}
        >
          {THEMES.map(({ value, label }) => (
            <label key={value} className="flex items-center gap-2">
              <RadioGroupItem value={value} />
              {t(label)}
            </label>
          ))}
        </RadioGroup>
      </fieldset>
    </>
  );
}
