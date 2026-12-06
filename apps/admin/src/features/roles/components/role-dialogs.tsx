import type { Role } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { OrgError, errorCode, type OrgContext } from '../../../shared/org-access';
import { Button, Dialog, Input } from '../../../shared/ui';
import { deleteRole, duplicateRole, invalidateRoles } from '../api/queries';
import { roleMessages } from '../messages';

type DuplicateProps = {
  org: OrgContext;
  role: Role | undefined;
  onClose: () => void;
  onDone: (role: Role) => void;
};

export function DuplicateRoleDialog(props: DuplicateProps) {
  return <DuplicateBody key={props.role?.id ?? 'none'} {...props} />;
}

function DuplicateBody({ org, role, onClose, onDone }: DuplicateProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState(role ? t(roleMessages.duplicateName, { name: role.name }) : '');
  const mutation = useMutation({
    mutationFn: () => duplicateRole(org.api, role?.id ?? '', name.trim()),
    onSuccess: async (copy) => {
      await invalidateRoles(queryClient);
      onDone(copy);
    },
  });
  return (
    <Dialog
      open={role !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(roleMessages.duplicateTitle, { name: role?.name ?? '' })}
      footer={
        <Button
          variant="primary"
          disabled={mutation.isPending || name.trim().length < 2}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(roleMessages.duplicate)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(roleMessages.name)}</span>
          <Input
            value={name}
            maxLength={64}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        {mutation.isError ? <OrgError error={mutation.error} /> : null}
      </div>
    </Dialog>
  );
}

type DeleteProps = {
  org: OrgContext;
  role: Role | undefined;
  /** Roles of the same level that members can move to. */
  alternatives: readonly Role[];
  onClose: () => void;
  onDone: () => void;
};

export function DeleteRoleDialog(props: DeleteProps) {
  return <DeleteBody key={props.role?.id ?? 'none'} {...props} />;
}

/** Deleting a role members hold needs the role they move to (F02 12.14, DEPENDENCY). */
function DeleteBody({ org, role, alternatives, onClose, onDone }: DeleteProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState('');
  const mutation = useMutation({
    mutationFn: () => deleteRole(org.api, role?.id ?? '', target || undefined),
    onSuccess: async () => {
      await invalidateRoles(queryClient);
      onDone();
    },
  });
  const needsTarget =
    (role?.assignment_count ?? 0) > 0 || errorCode(mutation.error) === 'DEPENDENCY';
  const options = alternatives.filter((candidate) => candidate.id !== role?.id);
  return (
    <Dialog
      open={role !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(roleMessages.deleteTitle, { name: role?.name ?? '' })}
      description={t(roleMessages.deleteBody)}
      footer={
        <Button
          variant="danger"
          disabled={mutation.isPending || (needsTarget && target === '')}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(roleMessages.delete)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {needsTarget ? (
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(roleMessages.reassignLabel)}</span>
            <select
              className="border-border-strong bg-bg h-8 rounded-md border px-2 text-sm"
              value={target}
              onChange={(event) => {
                setTarget(event.target.value);
              }}
            >
              <option value="" />
              {options.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {mutation.isError && errorCode(mutation.error) !== 'DEPENDENCY' ? (
          <OrgError error={mutation.error} />
        ) : null}
      </div>
    </Dialog>
  );
}
