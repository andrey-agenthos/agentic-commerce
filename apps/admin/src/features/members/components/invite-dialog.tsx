import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { OrgError, codeMessage, type OrgContext } from '../../../shared/org-access';
import { Button, Dialog } from '../../../shared/ui';
import { rolesQuery } from '../../roles';
import { createInvitations, invalidateMembers } from '../api/queries';
import { memberMessages } from '../messages';
import { SELECT_CLASS } from './members-panel';

export const MAX_INVITES = 50;
const TEXTAREA_CLASS =
  'border-border-strong bg-bg w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:glow-focus';

export function parseEmails(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((item) => item !== ''))];
}

type InviteDialogProps = { org: OrgContext; open: boolean; onOpenChange: (open: boolean) => void };

export function InviteDialog(props: InviteDialogProps) {
  // Keyed on `open`: the form starts empty every time.
  return <InviteDialogBody key={String(props.open)} {...props} />;
}

/**
 * The invite modal of F02 12.12. Organization role only: the store-level access rows are added
 * from the member's page after they join (they stay editable on the invitation through the API).
 */
function InviteDialogBody({ org, open, onOpenChange }: InviteDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [roleId, setRoleId] = useState('');
  const [message, setMessage] = useState('');
  const roles = useQuery({ ...rolesQuery(org.api), enabled: open });
  const orgRoles = (roles.data?.items ?? []).filter(
    (role) => role.level === 'org' && role.key !== 'owner',
  );
  const emails = parseEmails(text);
  const effectiveRole =
    roleId || (orgRoles.find((role) => role.key === 'viewer') ?? orgRoles[0])?.id || '';
  const mutation = useMutation({
    mutationFn: () => createInvitations(org.api, { emails, roleId: effectiveRole, message }),
    onSuccess: () => invalidateMembers(queryClient),
  });
  const result = mutation.data;
  const tooMany = emails.length > MAX_INVITES;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(memberMessages.inviteTitle)}
      footer={
        result ? (
          <Button
            variant="primary"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(memberMessages.inviteDone)}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={mutation.isPending || emails.length === 0 || tooMany || effectiveRole === ''}
            onClick={() => {
              mutation.mutate();
            }}
          >
            {t(memberMessages.inviteSend, { count: emails.length })}
          </Button>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-3 text-sm">
          <p role="status">{t(memberMessages.inviteSent, { count: result.items.length })}</p>
          {result.skipped.length > 0 ? (
            <div>
              <p className="font-medium">{t(memberMessages.inviteSkipped)}</p>
              <ul className="mt-1 flex flex-col gap-1">
                {result.skipped.map((item) => (
                  <li key={item.email} className="flex gap-2">
                    <span className="font-medium">{item.email}</span>
                    <span className="text-bad-fg">{t(codeMessage(item.code))}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(memberMessages.inviteEmails)}</span>
            <textarea
              rows={3}
              aria-label={t(memberMessages.inviteEmails)}
              className={TEXTAREA_CLASS}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <span className="text-muted-fg text-xs">
              {t(memberMessages.inviteEmailsHint, { max: MAX_INVITES })}
            </span>
            {tooMany ? (
              <span role="alert" className="text-bad-fg text-xs">
                {t(memberMessages.inviteTooMany, { max: MAX_INVITES })}
              </span>
            ) : null}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(memberMessages.inviteRole)}</span>
            <select
              className={SELECT_CLASS}
              value={effectiveRole}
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
              className={TEXTAREA_CLASS}
              value={message}
              onChange={(event) => {
                setMessage(event.target.value);
              }}
            />
          </label>
          {mutation.isError ? <OrgError error={mutation.error} /> : null}
        </div>
      )}
    </Dialog>
  );
}
