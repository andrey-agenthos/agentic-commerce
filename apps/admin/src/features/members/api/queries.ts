import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  invitationAccept,
  invitationCreate,
  invitationDecline,
  invitationList,
  invitationPreview,
  invitationResend,
  invitationRevoke,
  invitationUpdate,
  memberAddAssignment,
  memberGet,
  memberList,
  memberReactivate,
  memberRemove,
  memberRemoveAssignment,
  memberResetMfa,
  orgMembersSecurityList,
  memberSuspend,
  memberUpdateProfile,
  memberUpdateRoles,
  organizationAcceptOwnership,
  type AssignmentInput,
} from '@commerce/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { MembersSearch } from '../lib/search';

const STALE_MS = 30_000;

export function membersQuery(client: ApiClientOptions, search: MembersSearch) {
  return queryOptions({
    ...operationQueryOptions(client, memberList, {
      first: 100,
      ...(search.q?.trim() ? { search: search.q.trim() } : {}),
      ...(search.status ? { status: search.status } : {}),
      ...(search.mfa ? { has_mfa: search.mfa === 'yes' } : {}),
      ...(search.outside ? { outside_allowed_domains: true } : {}),
    }),
    staleTime: STALE_MS,
  });
}

export function memberQuery(client: ApiClientOptions, id: string) {
  return queryOptions({ ...operationQueryOptions(client, memberGet, { id }), staleTime: STALE_MS });
}

export function invitationsQuery(client: ApiClientOptions, search: MembersSearch) {
  return queryOptions({
    ...operationQueryOptions(client, invitationList, {
      first: 100,
      ...(search.invitation_status ? { status: search.invitation_status } : {}),
    }),
    staleTime: STALE_MS,
  });
}

/** Every cached member and invitation answer is stale after a change. */
export function invalidateMembers(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const name = query.queryKey[0];
      return typeof name === 'string' && /^(member|invitation|organization)\./.test(name);
    },
  });
}

export type MemberAction = 'suspend' | 'reactivate' | 'remove';

export async function runMemberAction(client: ApiClientOptions, action: MemberAction, id: string) {
  if (action === 'suspend') await callOperation(client, memberSuspend, { id });
  else if (action === 'reactivate') await callOperation(client, memberReactivate, { id });
  else await callOperation(client, memberRemove, { id });
}

export function updateMemberRoles(
  client: ApiClientOptions,
  id: string,
  assignments: AssignmentInput[],
  expectedVersion: number,
) {
  return callOperation(client, memberUpdateRoles, {
    id,
    assignments,
    expected_version: expectedVersion,
  });
}

export function addAssignment(
  client: ApiClientOptions,
  memberId: string,
  assignment: AssignmentInput,
) {
  return callOperation(client, memberAddAssignment, { member_id: memberId, assignment });
}

export function removeAssignment(client: ApiClientOptions, assignmentId: string) {
  return callOperation(client, memberRemoveAssignment, { assignment_id: assignmentId });
}

export function updateProfile(
  client: ApiClientOptions,
  input: { id: string; title: string | null; note: string | null; version: number },
) {
  return callOperation(client, memberUpdateProfile, {
    id: input.id,
    title: input.title,
    note: input.note,
    expected_version: input.version,
  });
}

export function resetMfa(client: ApiClientOptions, id: string) {
  return callOperation(client, memberResetMfa, { id });
}

export function createInvitations(
  client: ApiClientOptions,
  input: { emails: string[]; roleId: string; message: string },
) {
  return callOperation(client, invitationCreate, {
    emails: input.emails,
    assignments: [{ role_id: input.roleId, scope_type: 'organization' }],
    ...(input.message.trim() ? { message: input.message.trim() } : {}),
  });
}

export type InvitationAction = 'resend' | 'revoke';

export async function runInvitationAction(
  client: ApiClientOptions,
  action: InvitationAction,
  id: string,
) {
  if (action === 'resend') await callOperation(client, invitationResend, { id });
  else await callOperation(client, invitationRevoke, { id });
}

export function updateInvitation(
  client: ApiClientOptions,
  input: { id: string; assignments: AssignmentInput[]; message: string; version: number },
) {
  return callOperation(client, invitationUpdate, {
    id: input.id,
    assignments: input.assignments,
    message: input.message.trim() === '' ? null : input.message.trim(),
    expected_version: input.version,
  });
}

// --- the public pages --------------------------------------------------------------------

export function invitationPreviewQuery(client: ApiClientOptions, token: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: the token identifies the answer; `client` is the service object
  return queryOptions({
    queryKey: [invitationPreview.name, token] as const,
    queryFn: () => callOperation(client, invitationPreview, { token }),
    retry: false,
  });
}

export function acceptInvitation(client: ApiClientOptions, token: string) {
  return callOperation(client, invitationAccept, { token });
}

export function declineInvitation(client: ApiClientOptions, token: string) {
  return callOperation(client, invitationDecline, { token });
}

export function acceptOwnership(client: ApiClientOptions, token: string) {
  return callOperation(client, organizationAcceptOwnership, { token });
}

/** F01 §12.12: two-step state with its deadline, per member; the members list reads it for the Security column. */
export function membersSecurityQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, orgMembersSecurityList, { first: 100 }),
    staleTime: STALE_MS,
  });
}
