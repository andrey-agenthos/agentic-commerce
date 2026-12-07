import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { OrgError, type OrgContext } from '../../../shared/org-access';
import { Button, ConfirmDialog, Select } from '../../../shared/ui';
import { rolesQuery } from '../../roles';
import {
  cancelTransfer,
  invalidateOrganization,
  ownershipTransferQuery,
  startTransfer,
  transferTargetQuery,
  transferTargetsQuery,
} from '../api/queries';
import { securityMessages } from '../messages';

/** The Transfer ownership block of the danger zone (F02 12.15): start, see the pending offer, cancel. */
export function OwnershipTransferCard({ org }: { org: OrgContext }) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const organizationId = org.organization.id;
  const pending = useQuery(ownershipTransferQuery(org.api, organizationId));
  const transfer = pending.data?.transfer ?? null;
  const targets = useQuery({
    ...transferTargetsQuery(org.api),
    enabled: pending.isSuccess && !transfer,
  });
  const roles = useQuery({ ...rolesQuery(org.api), enabled: pending.isSuccess && !transfer });
  const targetMember = useQuery({
    ...transferTargetQuery(org.api, transfer?.target_member_id ?? ''),
    enabled: transfer !== null,
  });
  const [targetId, setTargetId] = useState('');
  const [demoteTo, setDemoteTo] = useState('');
  const [confirming, setConfirming] = useState(false);

  const start = useMutation({
    mutationFn: () =>
      startTransfer(org.api, {
        id: organizationId,
        targetMemberId: targetId,
        demoteTo: demoteTo || undefined,
      }),
    onSuccess: () => invalidateOrganization(queryClient),
  });
  const cancel = useMutation({
    mutationFn: () => cancelTransfer(org.api, organizationId),
    onSuccess: () => invalidateOrganization(queryClient),
  });

  const candidates = (targets.data?.items ?? []).filter(
    (member) => member.org_role?.key !== 'owner',
  );
  const orgRoles = (roles.data?.items ?? []).filter(
    (role) => role.level === 'org' && role.key !== 'owner',
  );
  const chosen = candidates.find((member) => member.id === targetId);
  const chosenName = chosen ? (chosen.user.full_name ?? chosen.user.email) : '';
  const targetName = targetMember.data
    ? (targetMember.data.user.full_name ?? targetMember.data.user.email)
    : (transfer?.target_member_id ?? '');

  return (
    <section className="border-border flex flex-col gap-3 rounded-lg border p-4">
      <h3 className="text-sm font-semibold">{t(securityMessages.transferTitle)}</h3>
      <p className="text-muted-fg text-sm">{t(securityMessages.transferBody)}</p>
      {transfer ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="text-sm">
            {t(securityMessages.transferPending, {
              name: targetName,
              date: format.dateTime(transfer.expires_at),
            })}
          </p>
          <div>
            <Button
              disabled={cancel.isPending}
              onClick={() => {
                cancel.mutate();
              }}
            >
              {t(securityMessages.transferCancel)}
            </Button>
          </div>
          {cancel.isError ? <OrgError error={cancel.error} /> : null}
        </div>
      ) : (
        <div className="flex max-w-sm flex-col gap-3 text-sm">
          {targets.isSuccess && candidates.length === 0 ? (
            <p className="text-muted-fg">{t(securityMessages.transferNoMembers)}</p>
          ) : null}
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(securityMessages.transferTarget)}</span>
            <Select
              value={targetId}
              onValueChange={setTargetId}
              options={[
                { value: '', label: t(securityMessages.transferTargetPlaceholder) },
                ...candidates.map((member) => ({
                  value: member.id,
                  label: member.user.full_name ?? member.user.email,
                })),
              ]}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(securityMessages.transferDemote)}</span>
            <Select
              value={demoteTo}
              onValueChange={setDemoteTo}
              options={[
                { value: '', label: t(securityMessages.transferStay) },
                ...orgRoles.map((role) => ({ value: role.id, label: role.name })),
              ]}
            />
          </label>
          <div>
            <Button
              variant="danger"
              disabled={targetId === '' || start.isPending}
              onClick={() => {
                start.reset();
                setConfirming(true);
              }}
            >
              {t(securityMessages.transferStart)}
            </Button>
          </div>
          {start.isError ? <OrgError error={start.error} /> : null}
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(securityMessages.transferConfirmTitle, { name: chosenName })}
        body={t(securityMessages.transferConfirmBody)}
        confirmLabel={t(securityMessages.transferStart)}
        destructive
        onConfirm={() => {
          start.mutate();
        }}
      />
    </section>
  );
}
