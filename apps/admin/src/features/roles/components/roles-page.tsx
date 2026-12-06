import type { Permission, Role } from '@commerce/contracts';
import { expandImplied } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { useOrg, type OrgContext } from '../../../shared/org-access';
import { Button, PageHeader } from '../../../shared/ui';
import { permissionCatalogQuery, rolesQuery } from '../api/queries';
import { roleMessages } from '../messages';
import { DeleteRoleDialog, DuplicateRoleDialog } from './role-dialogs';
import { RoleEditor } from './role-editor';

const orgRoute = getRouteApi('/o/$orgSlug/roles');

type Mode = 'view' | 'edit' | 'create';

/** Roles (F02 12.14): system and custom roles; custom roles are created, edited, duplicated, deleted. */
export function RolesPage() {
  const t = useT();
  const { orgSlug } = orgRoute.useParams();
  const org = useOrg(orgSlug);
  const roles = useSuspenseQuery(rolesQuery(org.api)).data.items;
  const catalog = useSuspenseQuery(permissionCatalogQuery(org.api)).data.items;
  const [selectedId, setSelectedId] = useState<string | undefined>(roles[0]?.id);
  const [mode, setMode] = useState<Mode>('view');
  const [duplicating, setDuplicating] = useState<Role | undefined>();
  const [deleting, setDeleting] = useState<Role | undefined>();
  const selected = roles.find((role) => role.id === selectedId) ?? roles[0];
  const canWrite = org.can('org.roles:write');

  function select(id: string) {
    setSelectedId(id);
    setMode('view');
  }

  const sections = [
    { key: 'org', title: roleMessages.sectionOrg, items: roles.filter((r) => r.level === 'org') },
    {
      key: 'store',
      title: roleMessages.sectionStore,
      items: roles.filter((r) => r.level === 'store'),
    },
  ].filter((section) => section.items.length > 0);

  return (
    <>
      <PageHeader
        title={t(roleMessages.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                setMode('create');
              }}
            >
              {t(roleMessages.create)}
            </Button>
          ) : null
        }
      />
      <div className="grid grid-cols-[16rem_1fr] gap-6 p-4">
        <nav aria-label={t(roleMessages.listLabel)} className="flex flex-col gap-3">
          {sections.map((section) => (
            <div key={section.key}>
              <h2 className="text-muted-fg px-2 pb-1 text-xs font-semibold uppercase">
                {t(section.title)}
              </h2>
              <ul className="flex flex-col gap-1">
                {section.items.map((role) => (
                  <li key={role.id}>
                    <button
                      type="button"
                      aria-current={
                        role.id === selected?.id && mode !== 'create' ? 'true' : undefined
                      }
                      onClick={() => {
                        select(role.id);
                      }}
                      className="hover:bg-subtle aria-[current=true]:bg-subtle w-full rounded-md px-2 py-1.5 text-left text-sm"
                    >
                      {role.name}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        {mode === 'create' ? (
          <RoleEditor
            org={org}
            catalog={catalog}
            onClose={() => {
              setMode('view');
            }}
            onSaved={(role) => {
              select(role.id);
            }}
          />
        ) : mode === 'edit' && selected ? (
          <RoleEditor
            key={selected.id}
            org={org}
            catalog={catalog}
            role={selected}
            onClose={() => {
              setMode('view');
            }}
            onSaved={() => {
              setMode('view');
            }}
          />
        ) : selected ? (
          <div>
            <RoleDetail role={selected} catalog={catalog} />
            <RoleActions
              org={org}
              role={selected}
              onEdit={() => {
                setMode('edit');
              }}
              onDuplicate={setDuplicating}
              onDelete={setDeleting}
            />
          </div>
        ) : null}
      </div>
      <DuplicateRoleDialog
        org={org}
        role={duplicating}
        onClose={() => {
          setDuplicating(undefined);
        }}
        onDone={(copy) => {
          setDuplicating(undefined);
          select(copy.id);
        }}
      />
      <DeleteRoleDialog
        org={org}
        role={deleting}
        alternatives={roles.filter((r) => deleting && r.level === deleting.level)}
        onClose={() => {
          setDeleting(undefined);
        }}
        onDone={() => {
          setDeleting(undefined);
          setSelectedId(undefined);
        }}
      />
    </>
  );
}

type ActionsProps = {
  org: OrgContext;
  role: Role;
  onEdit: () => void;
  onDuplicate: (role: Role) => void;
  onDelete: (role: Role) => void;
};

function RoleActions({ org, role, onEdit, onDuplicate, onDelete }: ActionsProps) {
  const t = useT();
  if (!org.can('org.roles:write')) return null;
  return (
    <div className="mt-6 flex flex-col gap-2">
      {role.is_system ? (
        <p className="text-muted-fg text-sm">{t(roleMessages.systemReadOnly)}</p>
      ) : null}
      <div className="flex gap-2">
        <Button
          onClick={() => {
            onDuplicate(role);
          }}
        >
          {t(roleMessages.duplicate)}
        </Button>
        {role.is_system ? null : (
          <>
            <Button onClick={onEdit}>{t(roleMessages.edit)}</Button>
            <Button
              variant="danger"
              onClick={() => {
                onDelete(role);
              }}
            >
              {t(roleMessages.delete)}
            </Button>
          </>
        )}
      </div>
    </div>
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
