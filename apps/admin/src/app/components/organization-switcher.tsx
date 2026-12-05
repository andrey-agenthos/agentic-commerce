import { useSuspenseQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { myOrganizationsQuery, organizationMessages } from '../../features/organizations';
import { useT } from '../../shared/i18n';
import { Menu, MenuItem, MenuSeparator } from './menu';

/** Organizations the user belongs to, from `organization.list_mine` (F02 12.2). */
export function OrganizationSwitcher({ currentSlug }: { currentSlug: string }) {
  const t = useT();
  const router = useRouter();
  const { data } = useSuspenseQuery(myOrganizationsQuery(router.options.context.api));
  const current = data.items.find((item) => item.organization.slug === currentSlug);

  return (
    <Menu
      label={t(organizationMessages.switcherLabel)}
      trigger={<span>{current?.organization.name ?? currentSlug}</span>}
    >
      {data.items.map(({ organization, membership_status }) => (
        <MenuItem
          key={organization.id}
          disabled={membership_status !== 'active'}
          onSelect={() => {
            void router.navigate({ to: '/o/$orgSlug', params: { orgSlug: organization.slug } });
          }}
        >
          <span aria-current={organization.slug === currentSlug ? 'true' : undefined}>
            {membership_status === 'active'
              ? organization.name
              : t(organizationMessages.suspendedSuffix, { name: organization.name })}
          </span>
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        onSelect={() => {
          void router.navigate({ to: '/onboarding/organization' });
        }}
      >
        {t(organizationMessages.createNew)}
      </MenuItem>
    </Menu>
  );
}
