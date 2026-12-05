import type { Permission, Role } from '@commerce/contracts';
import { expandImplied } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { permissionCatalogQuery, rolesQuery } from '../api/queries';
import { roleMessages } from '../messages';

const orgRoute = getRouteApi('/o/$orgSlug/roles');

/** Read-only role editor (F02.3, §12.14): roles on the left, the permissions of one on the right. */
export function RolesPage() {
  const t = useT();
  const { orgSlug } = orgRoute.useParams();
  const api = { ...useRouter().options.context.api, organization: orgSlug };
  const roles = useSuspenseQuery(rolesQuery(api)).data.items;
  const catalog = useSuspenseQuery(permissionCatalogQuery(api)).data.items;
  const [selectedId, setSelectedId] = useState<string | undefined>(roles[0]?.id);
  const selected = roles.find((role) => role.id === selectedId) ?? roles[0];

  return (
    <>
      <PageHeader title={t(roleMessages.title)} />
      <div className="grid grid-cols-[16rem_1fr] gap-6 p-4">
        <nav aria-label={t(roleMessages.listLabel)}>
          <ul className="flex flex-col gap-1">
            {roles.map((role) => (
              <li key={role.id}>
                <button
                  type="button"
                  aria-current={role.id === selected?.id ? 'true' : undefined}
                  onClick={() => {
                    setSelectedId(role.id);
                  }}
                  className="hover:bg-subtle aria-[current=true]:bg-subtle w-full rounded-md px-2 py-1.5 text-left text-sm"
                >
                  {role.name}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        {selected ? <RoleDetail role={selected} catalog={catalog} /> : null}
      </div>
    </>
  );
}

function RoleDetail({ role, catalog }: { role: Role; catalog: readonly Permission[] }) {
  const t = useT();
  const granted = expandImplied(role.permission_codes);
  const groups = new Map<string, Permission[]>();
  for (const permission of catalog) {
    if (!role.has_super_access && !granted.has(permission.code)) continue;
    groups.set(permission.group_key, [...(groups.get(permission.group_key) ?? []), permission]);
  }

  return (
    <section aria-labelledby="role-name">
      <h2 id="role-name" className="text-lg font-semibold">
        {role.name}
      </h2>
      <p className="text-muted-fg text-sm">
        {t(roleMessages.summary, {
          kind: t(role.is_system ? roleMessages.system : roleMessages.custom),
          level: t(role.level === 'org' ? roleMessages.levelOrg : roleMessages.levelStore),
          members: t(roleMessages.members, { count: String(role.assignment_count) }),
        })}
      </p>
      {role.has_super_access ? <p className="mt-3 text-sm">{t(roleMessages.superAccess)}</p> : null}
      <h3 className="mt-4 text-sm font-semibold">{t(roleMessages.permissionsHeading)}</h3>
      {groups.size === 0 ? (
        <p className="text-muted-fg text-sm">{t(roleMessages.noPermissions)}</p>
      ) : null}
      {[...groups].map(([group, permissions]) => (
        <div key={group} className="mt-3">
          <h4 className="text-muted-fg text-xs font-semibold uppercase">{group}</h4>
          <ul className="mt-1 flex flex-col gap-0.5">
            {permissions.map((permission) => (
              <li key={permission.code} className="flex items-center gap-2 text-sm">
                <code className="text-xs">{permission.code}</code>
                <span>{permission.name}</span>
                {permission.is_sensitive ? (
                  <span className="text-xs text-amber-700">{t(roleMessages.sensitive)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
