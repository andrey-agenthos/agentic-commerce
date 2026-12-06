import type { Permission, Role } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { OrgError, type OrgContext } from '../../../shared/org-access';
import { Button, Checkbox, Input } from '../../../shared/ui';
import { createRole, invalidateRoles, updateRole } from '../api/queries';
import { groupFor, impliedBy } from '../lib/permission-tree';
import { roleMessages } from '../messages';

type RoleEditorProps = {
  org: OrgContext;
  catalog: readonly Permission[];
  /** The role to edit; absent when creating. */
  role?: Role | undefined;
  onClose: () => void;
  onSaved: (role: Role) => void;
};

const SELECT_CLASS =
  'border-border-strong bg-bg h-8 rounded-md border px-2 text-sm outline-none focus:border-accent focus:glow-focus';

/** The custom role editor (F02 12.14): name, description, level, the permission matrix by group. */
export function RoleEditor({ org, catalog, role, onClose, onSaved }: RoleEditorProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [level, setLevel] = useState<'org' | 'store'>(role?.level ?? 'store');
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    new Set(role?.permission_codes ?? []),
  );
  const groups = groupFor(level, catalog);
  const implied = impliedBy(selected, catalog);
  // The catalog is the grantable set; org-scope codes the caller lacks cannot be granted by them.
  const lacks = (permission: Permission) => permission.scope === 'org' && !org.can(permission.code);
  const locked = (permission: Permission) => !permission.available || lacks(permission);

  const mutation = useMutation({
    mutationFn: () => {
      const draft = { name: name.trim(), description, codes: [...selected] };
      return role
        ? updateRole(org.api, { id: role.id, version: role.version, draft })
        : createRole(org.api, level, draft);
    },
    onSuccess: async (saved) => {
      await invalidateRoles(queryClient);
      onSaved(saved);
    },
  });

  function toggle(codes: readonly string[], on: boolean) {
    const next = new Set(selected);
    for (const code of codes) {
      if (on) next.add(code);
      else next.delete(code);
    }
    setSelected(next);
  }

  return (
    <form
      aria-label={t(role ? roleMessages.editorTitleEdit : roleMessages.editorTitleCreate, {
        name: role?.name ?? '',
      })}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected.size > 0 && name.trim().length >= 2) mutation.mutate();
      }}
    >
      <h2 className="text-lg font-semibold">
        {t(role ? roleMessages.editorTitleEdit : roleMessages.editorTitleCreate, {
          name: role?.name ?? '',
        })}
      </h2>
      <div className="grid max-w-xl gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(roleMessages.name)}</span>
          <Input
            value={name}
            minLength={2}
            maxLength={64}
            required
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(roleMessages.description)}</span>
          <Input
            value={description}
            maxLength={500}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(roleMessages.level)}</span>
          <select
            className={SELECT_CLASS}
            value={level}
            disabled={role !== undefined}
            onChange={(event) => {
              setLevel(event.target.value === 'org' ? 'org' : 'store');
              setSelected(new Set());
            }}
          >
            <option value="org">{t(roleMessages.levelOrg)}</option>
            <option value="store">{t(roleMessages.levelStore)}</option>
          </select>
        </label>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-semibold">{t(roleMessages.permissionPicker)}</legend>
        {[...groups].map(([group, permissions]) => {
          const editable = permissions.filter((permission) => !locked(permission));
          const all = editable.length > 0 && editable.every((p) => selected.has(p.code));
          return (
            <div key={group} className="border-border rounded-lg border p-3">
              <label className="flex items-center gap-2 text-xs font-semibold uppercase">
                <Checkbox
                  aria-label={t(roleMessages.selectGroup, { group })}
                  checked={all}
                  disabled={editable.length === 0}
                  onCheckedChange={(checked) => {
                    toggle(
                      editable.map((permission) => permission.code),
                      checked,
                    );
                  }}
                />
                {group}
              </label>
              <ul className="mt-2 flex flex-col gap-1">
                {permissions.map((permission) => {
                  const isImplied = implied.has(permission.code);
                  const disabled = locked(permission) && !selected.has(permission.code);
                  return (
                    <li key={permission.code}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={selected.has(permission.code) || isImplied}
                          disabled={disabled || isImplied}
                          onCheckedChange={(checked) => {
                            toggle([permission.code], checked);
                          }}
                        />
                        <code className="text-xs">{permission.code}</code>
                        <span>{permission.name}</span>
                        {permission.is_sensitive ? (
                          <span className="text-warn-fg text-xs">{t(roleMessages.sensitive)}</span>
                        ) : null}
                        {isImplied ? (
                          <span className="text-muted-fg text-xs">
                            {t(roleMessages.implied, { code: implied.get(permission.code) ?? '' })}
                          </span>
                        ) : null}
                        {!permission.available ? (
                          <span className="text-muted-fg text-xs">{t(roleMessages.notInPlan)}</span>
                        ) : lacks(permission) ? (
                          <span className="text-muted-fg text-xs">
                            {t(roleMessages.cannotGrant)}
                          </span>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </fieldset>

      {selected.size === 0 ? (
        <p className="text-muted-fg text-sm">{t(roleMessages.selectAtLeastOne)}</p>
      ) : null}
      {mutation.isError ? <OrgError error={mutation.error} /> : null}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.isPending || selected.size === 0 || name.trim().length < 2}
        >
          {t(roleMessages.save)}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t(roleMessages.cancel)}
        </Button>
      </div>
    </form>
  );
}
