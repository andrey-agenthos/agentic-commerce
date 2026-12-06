import { ApiRequestError } from '@commerce/api-client';
import type { AssignmentInput, MemberDetail, RoleAssignment } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { OrgError, useOrg, type OrgContext } from '../../../shared/org-access';
import {
  Button,
  ConfirmDialog,
  Dialog,
  ErrorPanel,
  Input,
  PageHeader,
  StatusBadge,
} from '../../../shared/ui';
import { switchTargetsQuery } from '../../dashboard';
import { rolesQuery } from '../../roles';
import {
  addAssignment,
  invalidateMembers,
  memberQuery,
  removeAssignment,
  resetMfa,
  runMemberAction,
  updateMemberRoles,
  updateProfile,
  type MemberAction,
} from '../api/queries';
import { memberMessages } from '../messages';
import { SELECT_CLASS } from './members-panel';

const route = getRouteApi('/o/$orgSlug/members/$memberId');
const TEXTAREA_CLASS =
  'border-border-strong bg-bg w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:glow-focus';
const MANAGED_SOURCES = new Set(['scim', 'jit']);

/** Replaces `update_roles` input: the assignments this call may replace, as the API takes them. */
function asInput(assignment: RoleAssignment, roleId = assignment.role.id): AssignmentInput {
  return {
    role_id: roleId,
    scope_type: assignment.scope_type,
    ...(assignment.store_id ? { store_id: assignment.store_id } : {}),
    ...(assignment.environment_id ? { environment_id: assignment.environment_id } : {}),
    ...(assignment.environment_types
      ? { environment_types: assignment.environment_types as AssignmentInput['environment_types'] }
      : {}),
    ...(assignment.channel_ids ? { channel_ids: assignment.channel_ids } : {}),
    expires_at: assignment.expires_at,
  };
}

/** `/o/{org}/members/{member}` (F02 12.13): profile, organization role, store access, security. */
export function MemberDetailPage() {
  const t = useT();
  const { orgSlug, memberId } = route.useParams();
  const org = useOrg(orgSlug);
  const query = useQuery(memberQuery(org.api, memberId));
  return (
    <>
      <PageHeader title={t(memberMessages.detailTitle)}>
        <Link
          to="/o/$orgSlug/members"
          params={{ orgSlug }}
          className="text-muted-fg hover:text-fg text-sm"
        >
          {t(memberMessages.back)}
        </Link>
      </PageHeader>
      <div className="flex max-w-4xl flex-col gap-8 p-4">
        {query.isError ? (
          query.error instanceof ApiRequestError && query.error.status === 404 ? (
            <p role="alert">{t(memberMessages.notFound)}</p>
          ) : (
            <ErrorPanel
              error={query.error}
              onRetry={() => {
                void query.refetch();
              }}
            />
          )
        ) : query.data ? (
          <MemberBody org={org} orgSlug={orgSlug} member={query.data} />
        ) : (
          <p role="status" className="text-muted-fg text-sm">
            {t(memberMessages.loading)}
          </p>
        )}
      </div>
    </>
  );
}

type BodyProps = { org: OrgContext; orgSlug: string; member: MemberDetail };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="border-border border-b pb-1 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function MemberBody({ org, orgSlug, member }: BodyProps) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const name = member.user.full_name ?? member.user.email;
  const isOwner = member.org_role?.key === 'owner';
  const canWrite = org.can('org.members:write');
  const canRemove = org.can('org.members:remove');
  const canResetMfa = canWrite && org.can('org.ownership:transfer');
  const roles = useQuery({ ...rolesQuery(org.api), enabled: canWrite });
  const orgRoles = (roles.data?.items ?? []).filter(
    (role) => role.level === 'org' && role.key !== 'owner',
  );
  const targets = useSuspenseQuery(switchTargetsQuery(router.options.context.api)).data;
  const storeName = (id: string | null) =>
    targets.stores.find((store) => store.id === id)?.name ?? id ?? '';

  const [title, setTitle] = useState(member.title ?? '');
  const [note, setNote] = useState(member.note ?? '');
  const [roleId, setRoleId] = useState(member.org_role?.id ?? '');
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<MemberAction | 'reset_mfa' | undefined>();

  const done = () => invalidateMembers(queryClient);
  const profile = useMutation({
    mutationFn: () =>
      updateProfile(org.api, {
        id: member.id,
        title: title.trim() === '' ? null : title.trim(),
        note: note.trim() === '' ? null : note.trim(),
        version: member.version,
      }),
    onSuccess: done,
  });
  const changeRole = useMutation({
    mutationFn: () =>
      updateMemberRoles(
        org.api,
        member.id,
        member.assignments
          .filter((a) => !MANAGED_SOURCES.has(a.source))
          .map((a) => asInput(a, a.scope_type === 'organization' ? roleId : a.role.id)),
        member.version,
      ),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (assignmentId: string) => removeAssignment(org.api, assignmentId),
    onSuccess: done,
  });
  const danger = useMutation({
    mutationFn: async (action: MemberAction | 'reset_mfa') => {
      if (action === 'reset_mfa') return resetMfa(org.api, member.id);
      return runMemberAction(org.api, action, member.id);
    },
    onSuccess: async (_data, action) => {
      await done();
      if (action === 'remove') {
        await router.navigate({ to: '/o/$orgSlug/members', params: { orgSlug } });
      }
    },
  });
  const storeAssignments = member.assignments.filter((a) => a.scope_type !== 'organization');

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <p className="text-lg font-semibold">{name}</p>
          <p className="text-muted-fg text-sm">
            {member.user.email}
            {member.title ? ` · ${member.title}` : ''}
          </p>
        </div>
        <StatusBadge tone={member.status === 'active' ? 'ok' : 'warn'}>
          {t(
            member.status === 'active'
              ? memberMessages.statusActive
              : memberMessages.statusSuspended,
          )}
        </StatusBadge>
        <span className="text-muted-fg text-xs">
          {t(memberMessages.joined, { date: format.date(member.joined_at) })}
        </span>
      </div>

      <Section title={t(memberMessages.roleSection)}>
        {isOwner ? (
          <p className="flex items-center gap-2 text-sm">
            <StatusBadge tone="info">{member.org_role?.name}</StatusBadge>
            <span className="text-muted-fg">{t(memberMessages.ownerLocked)}</span>
          </p>
        ) : (
          <div className="flex items-center gap-2">
            <select
              aria-label={t(memberMessages.roleSection)}
              className={SELECT_CLASS}
              disabled={!canWrite}
              value={roleId}
              onChange={(event) => {
                setRoleId(event.target.value);
              }}
            >
              {member.org_role ? null : <option value="">{t(memberMessages.noRole)}</option>}
              {orgRoles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
            {canWrite ? (
              <Button
                disabled={changeRole.isPending || roleId === '' || roleId === member.org_role?.id}
                onClick={() => {
                  changeRole.mutate();
                }}
              >
                {t(memberMessages.changeRole)}
              </Button>
            ) : null}
          </div>
        )}
        {changeRole.isError ? <OrgError error={changeRole.error} /> : null}
        {changeRole.isSuccess ? (
          <p role="status" className="text-sm">
            {t(memberMessages.roleSaved)}
          </p>
        ) : null}
      </Section>

      <Section title={t(memberMessages.accessSection)}>
        {storeAssignments.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(memberMessages.noAssignments)}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-muted-fg border-border border-b text-xs">
              <tr>
                {(['role', 'scope', 'expires', 'source', 'actions'] as const).map((key) => (
                  <th key={key} scope="col" className="px-2 py-1.5 font-medium">
                    {t(memberMessages.assignmentColumns[key])}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {storeAssignments.map((assignment) => {
                const managed = MANAGED_SOURCES.has(assignment.source);
                return (
                  <tr key={assignment.id} className="border-border border-b">
                    <td className="px-2 py-1.5">{assignment.role.name}</td>
                    <td className="px-2 py-1.5">
                      {assignment.scope_type === 'store'
                        ? storeName(assignment.store_id)
                        : t(memberMessages.scope.environment, {
                            id: assignment.environment_id ?? '',
                          })}
                    </td>
                    <td className="num px-2 py-1.5">
                      {assignment.expires_at
                        ? format.date(assignment.expires_at)
                        : t(memberMessages.noExpiry)}
                    </td>
                    <td className="px-2 py-1.5">{t(memberMessages.sources[assignment.source])}</td>
                    <td className="px-2 py-1.5">
                      {managed ? (
                        <span className="text-muted-fg text-xs">{t(memberMessages.managed)}</span>
                      ) : canWrite ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t(memberMessages.removeAssignment, {
                            role: assignment.role.name,
                          })}
                          onClick={() => {
                            remove.mutate(assignment.id);
                          }}
                        >
                          {t(memberMessages.remove)}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {remove.isError ? <OrgError error={remove.error} /> : null}
        {canWrite ? (
          <div>
            <Button
              onClick={() => {
                setAdding(true);
              }}
            >
              {t(memberMessages.addAssignment)}
            </Button>
          </div>
        ) : null}
      </Section>

      <Section title={t(memberMessages.securitySection)}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={member.user.has_mfa ? 'ok' : 'neutral'}>
            {t(member.user.has_mfa ? memberMessages.mfaOn : memberMessages.mfaOff)}
          </StatusBadge>
          {member.user.sso_linked ? (
            <StatusBadge tone="info">{t(memberMessages.ssoLinked)}</StatusBadge>
          ) : null}
          {member.outside_allowed_domains ? (
            <StatusBadge tone="warn">{t(memberMessages.outsideDomains)}</StatusBadge>
          ) : null}
          {canResetMfa ? (
            <Button
              onClick={() => {
                danger.reset();
                setConfirm('reset_mfa');
              }}
            >
              {t(memberMessages.resetMfa)}
            </Button>
          ) : null}
        </div>
        {danger.isSuccess && danger.variables === 'reset_mfa' ? (
          <p role="status" className="text-sm">
            {t(memberMessages.resetMfaDone)}
          </p>
        ) : null}
      </Section>

      <Section title={t(memberMessages.titleLabel)}>
        <label className="flex max-w-sm flex-col gap-1 text-sm">
          <span>{t(memberMessages.titleLabel)}</span>
          <Input
            value={title}
            maxLength={100}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        </label>
        {canWrite ? (
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(memberMessages.noteLabel)}</span>
            <textarea
              rows={3}
              maxLength={1000}
              className={TEXTAREA_CLASS}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </label>
        ) : null}
        <div>
          <Button
            disabled={profile.isPending}
            onClick={() => {
              profile.mutate();
            }}
          >
            {t(memberMessages.saveProfile)}
          </Button>
        </div>
        {profile.isError ? <OrgError error={profile.error} /> : null}
        {profile.isSuccess ? (
          <p role="status" className="text-sm">
            {t(memberMessages.profileSaved)}
          </p>
        ) : null}
      </Section>

      {canWrite || canRemove ? (
        <Section title={t(memberMessages.dangerSection)}>
          <div className="flex gap-2">
            {canWrite ? (
              <Button
                onClick={() => {
                  danger.reset();
                  setConfirm(member.status === 'active' ? 'suspend' : 'reactivate');
                }}
              >
                {t(member.status === 'active' ? memberMessages.suspend : memberMessages.reactivate)}
              </Button>
            ) : null}
            {canRemove ? (
              <Button
                variant="danger"
                onClick={() => {
                  danger.reset();
                  setConfirm('remove');
                }}
              >
                {t(memberMessages.remove)}
              </Button>
            ) : null}
          </div>
        </Section>
      ) : null}
      {danger.isError ? <OrgError error={danger.error} /> : null}

      <ConfirmDialog
        open={confirm !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
        title={
          confirm === 'reset_mfa'
            ? t(memberMessages.resetMfaTitle, { name })
            : confirm === 'suspend'
              ? t(memberMessages.suspendTitle, { name })
              : confirm === 'reactivate'
                ? t(memberMessages.reactivateTitle, { name })
                : t(memberMessages.removeTitle, { name })
        }
        body={t(
          confirm === 'reset_mfa'
            ? memberMessages.resetMfaBody
            : confirm === 'suspend'
              ? memberMessages.suspendBody
              : confirm === 'reactivate'
                ? memberMessages.reactivateBody
                : memberMessages.removeBody,
        )}
        confirmLabel={t(
          confirm === 'reset_mfa'
            ? memberMessages.resetMfa
            : confirm === 'suspend'
              ? memberMessages.suspend
              : confirm === 'reactivate'
                ? memberMessages.reactivate
                : memberMessages.remove,
        )}
        destructive={confirm !== 'reactivate'}
        onConfirm={() => {
          if (confirm) danger.mutate(confirm);
        }}
      />
      <AddAssignmentDialog
        org={org}
        memberId={member.id}
        stores={targets.stores.filter((store) => store.organization_id === org.organization.id)}
        open={adding}
        onOpenChange={setAdding}
        onAdded={done}
      />
    </>
  );
}

type AddProps = {
  org: OrgContext;
  memberId: string;
  stores: readonly { id: string; name: string }[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => Promise<unknown>;
};

function AddAssignmentDialog(props: AddProps) {
  return <AddAssignmentBody key={String(props.open)} {...props} />;
}

/** Store-level access: one store, one store role, an optional expiry (F02 12.13). */
function AddAssignmentBody({ org, memberId, stores, open, onOpenChange, onAdded }: AddProps) {
  const t = useT();
  const roles = useQuery({ ...rolesQuery(org.api), enabled: open });
  const storeRoles = (roles.data?.items ?? []).filter((role) => role.level === 'store');
  const [storeId, setStoreId] = useState('');
  const [roleId, setRoleId] = useState('');
  const [expires, setExpires] = useState('');
  const effectiveStore = storeId || stores[0]?.id || '';
  const effectiveRole = roleId || storeRoles[0]?.id || '';
  const mutation = useMutation({
    mutationFn: () =>
      addAssignment(org.api, memberId, {
        role_id: effectiveRole,
        scope_type: 'store',
        store_id: effectiveStore,
        ...(expires ? { expires_at: new Date(`${expires}T23:59:59`).toISOString() } : {}),
      }),
    onSuccess: async () => {
      await onAdded();
      onOpenChange(false);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(memberMessages.addAssignmentTitle)}
      footer={
        <Button
          variant="primary"
          disabled={mutation.isPending || effectiveStore === '' || effectiveRole === ''}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(memberMessages.add)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(memberMessages.assignmentStore)}</span>
          <select
            className={SELECT_CLASS}
            value={effectiveStore}
            onChange={(event) => {
              setStoreId(event.target.value);
            }}
          >
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(memberMessages.assignmentRole)}</span>
          <select
            className={SELECT_CLASS}
            value={effectiveRole}
            onChange={(event) => {
              setRoleId(event.target.value);
            }}
          >
            {storeRoles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(memberMessages.assignmentExpires)}</span>
          <Input
            type="date"
            value={expires}
            onChange={(event) => {
              setExpires(event.target.value);
            }}
          />
        </label>
        {mutation.isError ? <OrgError error={mutation.error} /> : null}
      </div>
    </Dialog>
  );
}
