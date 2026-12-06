import {
  authMfaChallenge,
  authMfaVerify,
  authPasskeyOptions,
  authSignInPasskey,
  authSignInPassword,
  authSignOut,
  authStepUpApprove,
  meChangePassword,
  meGet,
  meMfaRemoveFactor,
  meMfaRenameFactor,
  meMfaSetDefaultFactor,
  meMfaSmsEnrollStart,
  meMfaSmsEnrollVerify,
  meMfaTotpEnrollStart,
  meMfaTotpEnrollVerify,
  meMfaWebauthnRegisterFinish,
  meMfaWebauthnRegisterStart,
  meRecoveryCodesRegenerate,
  meRemovePassword,
  meSecurityEventsList,
  meSessionsList,
  meSessionsRename,
  meSessionsRevoke,
  meSessionsRevokeAll,
  meSetPassword,
  meStepUp,
  meStepUpOptions,
  meStepUpSendCode,
  meSwitchOrganization,
  meUpdateProfile,
  orgMembersSecurityList,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions, type QueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { callOperation, type ApiClientOptions } from './client.js';
import { operationQueryOptions } from './query.js';

// F01 §9.2 and §9.4: the personal account (`me.*`, `me_sessions.*`, `me_security_events.list`), the
// sign-in operations the dashboard drives (`auth.mfa_*`, passkeys) and the member security view.
// Each action is one typed function over `callOperation`; each read is a TanStack Query option.

type In<O extends { input: z.ZodType }> = z.input<O['input']>;

// --- reads -----------------------------------------------------------------------------------

/** The signed-in user: profile, login methods, factors, requirements of organizations. */
export function meQueryOptions(client: ApiClientOptions) {
  return operationQueryOptions(client, meGet, {});
}

export function sessionsQueryOptions(client: ApiClientOptions) {
  return operationQueryOptions(client, meSessionsList, {});
}

/** Which methods can confirm the user now; fetched when the step-up dialog opens, never cached. */
export function stepUpOptionsQueryOptions(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, meStepUpOptions, {}),
    staleTime: 0,
    gcTime: 0,
  });
}

export type SecurityEventsFilter = Omit<In<typeof meSecurityEventsList>, 'after'>;

/** The user's own security events, newest first, one page per cursor (`next_cursor`). */
export function securityEventsInfiniteOptions(
  client: ApiClientOptions,
  filter: SecurityEventsFilter = {},
) {
  return infiniteQueryOptions({
    queryKey: [
      meSecurityEventsList.name,
      client.organization ?? null,
      client.environmentId ?? null,
      'pages',
      filter,
    ] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        meSecurityEventsList,
        { ...filter, ...(pageParam ? { after: pageParam } : {}) },
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}

export type MembersSecurityFilter = Omit<In<typeof orgMembersSecurityList>, 'after'>;

/** Two-step, SSO and last sign-in of every member of the organization (F01 §12.12). */
export function membersSecurityInfiniteOptions(
  client: ApiClientOptions,
  filter: MembersSecurityFilter = {},
) {
  return infiniteQueryOptions({
    queryKey: [
      orgMembersSecurityList.name,
      client.organization ?? null,
      client.environmentId ?? null,
      'pages',
      filter,
    ] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        orgMembersSecurityList,
        { ...filter, ...(pageParam ? { after: pageParam } : {}) },
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}

// --- actions ---------------------------------------------------------------------------------

export const accountApi = {
  updateProfile: (c: ApiClientOptions, input: In<typeof meUpdateProfile>) =>
    callOperation(c, meUpdateProfile, input),
  changePassword: (c: ApiClientOptions, input: In<typeof meChangePassword>) =>
    callOperation(c, meChangePassword, input),
  setPassword: (c: ApiClientOptions, input: In<typeof meSetPassword>) =>
    callOperation(c, meSetPassword, input),
  removePassword: (c: ApiClientOptions) => callOperation(c, meRemovePassword, {}),

  stepUp: (c: ApiClientOptions, input: In<typeof meStepUp>) => callOperation(c, meStepUp, input),
  stepUpSendCode: (c: ApiClientOptions) => callOperation(c, meStepUpSendCode, {}),
  stepUpApprove: (c: ApiClientOptions, input: In<typeof authStepUpApprove>) =>
    callOperation(c, authStepUpApprove, input),

  totpEnrollStart: (c: ApiClientOptions) => callOperation(c, meMfaTotpEnrollStart, {}),
  totpEnrollVerify: (c: ApiClientOptions, input: In<typeof meMfaTotpEnrollVerify>) =>
    callOperation(c, meMfaTotpEnrollVerify, input),
  webauthnRegisterStart: (c: ApiClientOptions, input: In<typeof meMfaWebauthnRegisterStart>) =>
    callOperation(c, meMfaWebauthnRegisterStart, input),
  webauthnRegisterFinish: (c: ApiClientOptions, input: In<typeof meMfaWebauthnRegisterFinish>) =>
    callOperation(c, meMfaWebauthnRegisterFinish, input),
  smsEnrollStart: (c: ApiClientOptions, input: In<typeof meMfaSmsEnrollStart>) =>
    callOperation(c, meMfaSmsEnrollStart, input),
  smsEnrollVerify: (c: ApiClientOptions, input: In<typeof meMfaSmsEnrollVerify>) =>
    callOperation(c, meMfaSmsEnrollVerify, input),
  renameFactor: (c: ApiClientOptions, input: In<typeof meMfaRenameFactor>) =>
    callOperation(c, meMfaRenameFactor, input),
  setDefaultFactor: (c: ApiClientOptions, input: In<typeof meMfaSetDefaultFactor>) =>
    callOperation(c, meMfaSetDefaultFactor, input),
  removeFactor: (c: ApiClientOptions, input: In<typeof meMfaRemoveFactor>) =>
    callOperation(c, meMfaRemoveFactor, input),
  regenerateRecoveryCodes: (c: ApiClientOptions) => callOperation(c, meRecoveryCodesRegenerate, {}),

  renameSession: (c: ApiClientOptions, input: In<typeof meSessionsRename>) =>
    callOperation(c, meSessionsRename, input),
  revokeSession: (c: ApiClientOptions, input: In<typeof meSessionsRevoke>) =>
    callOperation(c, meSessionsRevoke, input),
  revokeAllSessions: (c: ApiClientOptions, input: In<typeof meSessionsRevokeAll> = {}) =>
    callOperation(c, meSessionsRevokeAll, input),

  switchOrganization: (c: ApiClientOptions, input: In<typeof meSwitchOrganization>) =>
    callOperation(c, meSwitchOrganization, input),
} as const;

/** Sign-in operations: the password step, the second factor and passkeys (F01 §9.2). */
export const signInApi = {
  password: (c: ApiClientOptions, input: In<typeof authSignInPassword>) =>
    callOperation(c, authSignInPassword, input),
  signOut: (c: ApiClientOptions) => callOperation(c, authSignOut, {}),
  mfaChallenge: (c: ApiClientOptions, input: In<typeof authMfaChallenge>) =>
    callOperation(c, authMfaChallenge, input),
  mfaVerify: (c: ApiClientOptions, input: In<typeof authMfaVerify>) =>
    callOperation(c, authMfaVerify, input),
  passkeyOptions: (c: ApiClientOptions) => callOperation(c, authPasskeyOptions, {}),
  passkey: (c: ApiClientOptions, input: In<typeof authSignInPasskey>) =>
    callOperation(c, authSignInPasskey, input),
} as const;

/** Drops every cached answer of `me.*` reads after a change to the account. */
export function invalidateAccount(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const name = query.queryKey[0];
      return (
        typeof name === 'string' &&
        (name === meGet.name ||
          name.startsWith('me_sessions.') ||
          name.startsWith('me_security_events.'))
      );
    },
  });
}
