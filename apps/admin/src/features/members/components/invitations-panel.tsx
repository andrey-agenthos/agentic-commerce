import type { Invitation } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { OrgError, type OrgContext } from '../../../shared/org-access';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  ErrorPanel,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { rolesQuery } from '../../roles';
import {
  invalidateMembers,
  invitationsQuery,
  runInvitationAction,
  updateInvitation,
  type InvitationAction,
} from '../api/queries';
import { INVITATION_STATUSES, type MembersSearch } from '../lib/search';
import { memberMessages } from '../messages';
import { SELECT_CLASS } from './members-panel';

const TONE: Record<Invitation['status'], StatusTone> = {
  pending: 'info',
  accepted: 'ok',
  declined: 'neutral',
  revoked: 'neutral',
  expired: 'warn',
};
const DAY_MS = 86_400_000;

type PanelProps = {
  org: OrgContext;
  search: MembersSearch;
  update: (next: Partial<MembersSearch>) => void;
};

const ACTION_LABEL: Record<InvitationAction, MessageDescriptor> = {
  resend: memberMessages.resend,
  revoke: memberMessages.revoke,
};

function nameOf(invitation: Invitation): string {
  return invitation.email;
}

/** The invitations table (F02 12.11): status, resend, edit, revoke. Links are never shown. */
export function InvitationsPanel({ org, search, update }: PanelProps) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const query = useQuery(invitationsQuery(org.api, search));
  const [now] = useState(() => Date.now());
  const [revoking, setRevoking] = useState<Invitation | undefined>();
  const [editing, setEditing] = useState<Invitation | undefined>();
  const action = useMutation({
    mutationFn: (input: { action: InvitationAction; id: string }) =>
      runInvitationAction(org.api, input.action, input.id),
    onSuccess: () => invalidateMembers(queryClient),
  });
  const items = query.data?.items ?? [];
  const canInvite = org.can('org.members:invite');
  const columns = memberMessages.invitationColumns;

  return (
    <>
      <div className="border-border flex items-center gap-2 border-b px-4 py-2">
        <select
          aria-label={t(memberMessages.invitationStatusFilter)}
          className={SELECT_CLASS}
          value={search.invitation_status ?? ''}
          onChange={(event) => {
            update({
              invitation_status: (event.target.value ||
                undefined) as MembersSearch['invitation_status'],
            });
          }}
        >
          <option value="">{t(memberMessages.statusAny)}</option>
          {INVITATION_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(memberMessages.invitationStatus[status])}
            </option>
          ))}
        </select>
      </div>
      {action.isError ? (
        <div className="px-4 pt-3">
          <OrgError error={action.error} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {query.isError ? (
          <div className="p-4">
            <ErrorPanel
              error={query.error}
              onRetry={() => {
                void query.refetch();
              }}
            />
          </div>
        ) : query.isPending ? (
          <p role="status" className="text-muted-fg p-4 text-sm">
            {t(memberMessages.loading)}
          </p>
        ) : items.length === 0 ? (
          <EmptyPanel title={t(memberMessages.invitationsEmpty)} />
        ) : (
          <table
            aria-label={t(memberMessages.invitationsLabel)}
            className="w-full text-left text-sm"
          >
            <thead className="text-muted-fg border-border border-b text-xs">
              <tr>
                {(['email', 'invitedBy', 'sent', 'expires', 'status', 'actions'] as const).map(
                  (key) => (
                    <th key={key} scope="col" className="px-3 py-2 font-medium">
                      {t(columns[key])}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {items.map((invitation) => {
                const expiresSoon =
                  invitation.status === 'pending' &&
                  new Date(invitation.expires_at).getTime() - now < DAY_MS;
                const pending = invitation.status === 'pending';
                const email = nameOf(invitation);
                return (
                  <tr key={invitation.id} className="border-border hover:bg-subtle border-b">
                    <td className="px-3 py-2 font-medium">{email}</td>
                    <td className="px-3 py-2">
                      {invitation.invited_by.full_name ?? invitation.invited_by.email}
                    </td>
                    <td className="num px-3 py-2">
                      {t(memberMessages.sentCount, { count: invitation.send_count })}
                      {invitation.last_delivery_status === 'bounced' ? (
                        <StatusBadge tone="warn" className="ml-2">
                          {t(memberMessages.bounced)}
                        </StatusBadge>
                      ) : null}
                    </td>
                    <td className={`num px-3 py-2 ${expiresSoon ? 'text-bad-fg' : ''}`}>
                      {format.relative(invitation.expires_at)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone={TONE[invitation.status]}>
                        {t(memberMessages.invitationStatus[invitation.status])}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2">
                      {pending && canInvite ? (
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t(memberMessages.invitationAction, {
                              action: t(memberMessages.resend),
                              email,
                            })}
                            onClick={() => {
                              action.mutate({ action: 'resend', id: invitation.id });
                            }}
                          >
                            {t(memberMessages.resend)}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t(memberMessages.invitationAction, {
                              action: t(memberMessages.editInvitation),
                              email,
                            })}
                            onClick={() => {
                              setEditing(invitation);
                            }}
                          >
                            {t(memberMessages.editInvitation)}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t(memberMessages.invitationAction, {
                              action: t(ACTION_LABEL.revoke),
                              email,
                            })}
                            onClick={() => {
                              action.reset();
                              setRevoking(invitation);
                            }}
                          >
                            {t(memberMessages.revoke)}
                          </Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <ConfirmDialog
        open={revoking !== undefined}
        onOpenChange={(open) => {
          if (!open) setRevoking(undefined);
        }}
        title={t(memberMessages.revokeTitle)}
        body={t(memberMessages.revokeBody)}
        confirmLabel={t(memberMessages.revoke)}
        destructive
        onConfirm={() => {
          if (revoking) action.mutate({ action: 'revoke', id: revoking.id });
        }}
      />
      <EditInvitationDialog
        key={editing?.id ?? 'none'}
        org={org}
        invitation={editing}
        onClose={() => {
          setEditing(undefined);
        }}
      />
    </>
  );
}

type EditProps = { org: OrgContext; invitation: Invitation | undefined; onClose: () => void };

function EditInvitationDialog({ org, invitation, onClose }: EditProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const roles = useQuery({ ...rolesQuery(org.api), enabled: invitation !== undefined });
  const orgRoles = (roles.data?.items ?? []).filter(
    (role) => role.level === 'org' && role.key !== 'owner',
  );
  const [roleId, setRoleId] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  const current =
    invitation?.assignments.find((a) => a.scope_type === 'organization')?.role_id ?? '';
  const mutation = useMutation({
    mutationFn: () =>
      updateInvitation(org.api, {
        id: invitation?.id ?? '',
        assignments: (invitation?.assignments ?? []).map((assignment) =>
          assignment.scope_type === 'organization'
            ? { ...assignment, role_id: roleId ?? current }
            : assignment,
        ),
        message: message ?? invitation?.message ?? '',
        version: invitation?.version ?? 0,
      }),
    onSuccess: async () => {
      await invalidateMembers(queryClient);
      onClose();
    },
  });
  return (
    <Dialog
      open={invitation !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(memberMessages.editInvitationTitle)}
      footer={
        <Button
          variant="primary"
          disabled={mutation.isPending}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(memberMessages.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(memberMessages.inviteRole)}</span>
          <select
            className={SELECT_CLASS}
            value={roleId ?? current}
            onChange={(event) => {
              setRoleId(event.target.value);
            }}
          >
            {orgRoles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(memberMessages.inviteMessage)}</span>
          <textarea
            rows={2}
            maxLength={500}
            className="border-border-strong bg-bg w-full rounded-md border px-2.5 py-1.5 text-sm"
            value={message ?? invitation?.message ?? ''}
            onChange={(event) => {
              setMessage(event.target.value);
            }}
          />
        </label>
        {mutation.isError ? <OrgError error={mutation.error} /> : null}
      </div>
    </Dialog>
  );
}
