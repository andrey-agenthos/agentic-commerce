import type { Member, OrgMemberSecurity } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { OrgError, type OrgContext } from '../../../shared/org-access';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyPanel,
  ErrorPanel,
  Input,
  StatusBadge,
} from '../../../shared/ui';
import {
  invalidateMembers,
  membersQuery,
  membersSecurityQuery,
  runMemberAction,
  type MemberAction,
} from '../api/queries';
import type { MembersSearch } from '../lib/search';
import { memberMessages } from '../messages';

export const SELECT_CLASS =
  'border-border-strong bg-bg h-8 rounded-md border px-2 text-sm outline-none focus:border-accent focus:glow-focus';

type PanelProps = {
  org: OrgContext;
  orgSlug: string;
  search: MembersSearch;
  update: (next: Partial<MembersSearch>) => void;
};

const ACTION_LABEL: Record<MemberAction, MessageDescriptor> = {
  suspend: memberMessages.suspend,
  reactivate: memberMessages.reactivate,
  remove: memberMessages.remove,
};
const CONFIRM: Record<MemberAction, { title: MessageDescriptor; body: MessageDescriptor }> = {
  suspend: { title: memberMessages.suspendTitle, body: memberMessages.suspendBody },
  reactivate: { title: memberMessages.reactivateTitle, body: memberMessages.reactivateBody },
  remove: { title: memberMessages.removeTitle, body: memberMessages.removeBody },
};

export function displayName(member: Member): string {
  return member.user.full_name ?? member.user.email;
}

function MfaBadge({ enabled, state }: { enabled: boolean; state: OrgMemberSecurity | undefined }) {
  const t = useT();
  const format = useFormat();
  if (!enabled && state?.mfa === 'due' && state.mfa_deadline) {
    return (
      <StatusBadge tone="warn">
        {t(memberMessages.mfaDue, { date: format.date(state.mfa_deadline) })}
      </StatusBadge>
    );
  }
  if (!enabled && state?.mfa === 'required') {
    return <StatusBadge tone="bad">{t(memberMessages.mfaOverdue)}</StatusBadge>;
  }
  return (
    <StatusBadge tone={enabled ? 'ok' : 'neutral'}>
      {t(enabled ? memberMessages.mfaOn : memberMessages.mfaOff)}
    </StatusBadge>
  );
}

/** The members table with its filter row and row actions (F02 12.11). */
export function MembersPanel({ org, orgSlug, search, update }: PanelProps) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const query = useQuery(membersQuery(org.api, search));
  const security = useQuery(membersSecurityQuery(org.api));
  const securityOf = new Map((security.data?.items ?? []).map((item) => [item.member_id, item]));
  const [pending, setPending] = useState<{ action: MemberAction; member: Member } | undefined>();
  const action = useMutation({
    mutationFn: (input: { action: MemberAction; id: string }) =>
      runMemberAction(org.api, input.action, input.id),
    onSuccess: () => invalidateMembers(queryClient),
  });
  const members = query.data?.items ?? [];
  const filtered = Boolean(search.q || search.status || search.mfa || search.outside);
  const canWrite = org.can('org.members:write');
  const canRemove = org.can('org.members:remove');
  const columns = memberMessages.columns;

  return (
    <>
      <form
        role="search"
        aria-label={t(memberMessages.filtersLabel)}
        className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <Input
          key={`q-${search.q ?? ''}`}
          aria-label={t(memberMessages.search)}
          placeholder={t(memberMessages.search)}
          className="w-56"
          defaultValue={search.q ?? ''}
          onBlur={(event) => {
            if (event.target.value !== (search.q ?? '')) update({ q: event.target.value });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') update({ q: event.currentTarget.value });
          }}
        />
        <select
          aria-label={t(memberMessages.statusFilter)}
          className={SELECT_CLASS}
          value={search.status ?? ''}
          onChange={(event) => {
            update({ status: (event.target.value || undefined) as MembersSearch['status'] });
          }}
        >
          <option value="">{t(memberMessages.statusAny)}</option>
          <option value="active">{t(memberMessages.statusActive)}</option>
          <option value="suspended">{t(memberMessages.statusSuspended)}</option>
        </select>
        <select
          aria-label={t(memberMessages.mfaFilter)}
          className={SELECT_CLASS}
          value={search.mfa ?? ''}
          onChange={(event) => {
            update({ mfa: (event.target.value || undefined) as MembersSearch['mfa'] });
          }}
        >
          <option value="">{t(memberMessages.mfaAny)}</option>
          <option value="yes">{t(memberMessages.mfaYes)}</option>
          <option value="no">{t(memberMessages.mfaNo)}</option>
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <Checkbox
            checked={search.outside ?? false}
            onCheckedChange={(checked) => {
              update({ outside: checked ? true : undefined });
            }}
          />
          {t(memberMessages.outsideOnly)}
        </label>
        {filtered ? (
          <Button
            variant="ghost"
            onClick={() => {
              update({
                q: undefined,
                status: undefined,
                mfa: undefined,
                outside: undefined,
              });
            }}
          >
            {t(memberMessages.clearFilters)}
          </Button>
        ) : null}
      </form>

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
        ) : members.length === 0 ? (
          <EmptyPanel title={t(memberMessages.empty)} />
        ) : (
          <table aria-label={t(memberMessages.tableLabel)} className="w-full text-left text-sm">
            <thead className="text-muted-fg border-border border-b text-xs">
              <tr>
                {(['member', 'role', 'security', 'status', 'lastActive', 'actions'] as const).map(
                  (key) => (
                    <th key={key} scope="col" className="px-3 py-2 font-medium">
                      {t(columns[key])}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {members.map((member) => {
                const name = displayName(member);
                const actions: MemberAction[] = [];
                if (canWrite) actions.push(member.status === 'active' ? 'suspend' : 'reactivate');
                if (canRemove) actions.push('remove');
                return (
                  <tr key={member.id} className="border-border hover:bg-subtle border-b">
                    <td className="px-3 py-2">
                      <Link
                        to="/o/$orgSlug/members/$memberId"
                        params={{ orgSlug, memberId: member.id }}
                        aria-label={t(memberMessages.view, { name })}
                        className="font-medium underline-offset-2 hover:underline"
                      >
                        {name}
                      </Link>
                      <div className="text-muted-fg text-xs">{member.user.email}</div>
                    </td>
                    <td className="px-3 py-2">
                      {member.org_role ? (
                        <StatusBadge tone="neutral">{member.org_role.name}</StatusBadge>
                      ) : (
                        <span className="text-muted-fg">{t(memberMessages.noRole)}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <MfaBadge enabled={member.user.has_mfa} state={securityOf.get(member.id)} />
                        {member.user.sso_linked ? (
                          <StatusBadge tone="info">{t(memberMessages.ssoLinked)}</StatusBadge>
                        ) : null}
                        {member.outside_allowed_domains ? (
                          <StatusBadge tone="warn">{t(memberMessages.outsideDomains)}</StatusBadge>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone={member.status === 'active' ? 'ok' : 'warn'}>
                        {t(
                          member.status === 'active'
                            ? memberMessages.statusActive
                            : memberMessages.statusSuspended,
                        )}
                      </StatusBadge>
                    </td>
                    <td className="num px-3 py-2 whitespace-nowrap">
                      {member.last_active_at
                        ? format.relative(member.last_active_at)
                        : t(memberMessages.never)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex gap-1">
                        {actions.map((name_) => (
                          <Button
                            key={name_}
                            size="sm"
                            variant="ghost"
                            aria-label={t(memberMessages.memberAction, {
                              action: t(ACTION_LABEL[name_]),
                              name,
                            })}
                            onClick={() => {
                              action.reset();
                              setPending({ action: name_, member });
                            }}
                          >
                            {t(ACTION_LABEL[name_])}
                          </Button>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmDialog
        open={pending !== undefined}
        onOpenChange={(open) => {
          if (!open) setPending(undefined);
        }}
        title={
          pending ? t(CONFIRM[pending.action].title, { name: displayName(pending.member) }) : ''
        }
        body={pending ? t(CONFIRM[pending.action].body) : ''}
        confirmLabel={pending ? t(ACTION_LABEL[pending.action]) : ''}
        destructive={pending?.action !== 'reactivate'}
        onConfirm={() => {
          if (pending) action.mutate({ action: pending.action, id: pending.member.id });
        }}
      />
    </>
  );
}
