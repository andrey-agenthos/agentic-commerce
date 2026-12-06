import {
  ApiError,
  authEmailChangeConfirm,
  authEmailChangeRevert,
  authMagicLinkConsume,
  authMfaChallenge,
  authMfaVerify,
  authPasskeyOptions,
  authMagicLinkPoll,
  authMagicLinkRequest,
  authPasswordResetComplete,
  authPasswordResetRequest,
  authReportNotMe,
  authResendVerification,
  authSignInPasskey,
  authSignInPassword,
  authSignOut,
  authSignUp,
  authStepUpApprove,
  authUnlock,
  authVerifyEmail,
  decodePublicId,
  encodePublicId,
  meChangeEmail,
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
  orgSecurityEventsList,
} from '@commerce/contracts';
import {
  approveStepUp,
  changePassword,
  completePasswordReset,
  confirmEmailChange,
  consumeMagicLink,
  eventDto,
  getMe,
  listMembersSecurity,
  listSecurityEvents,
  listSessions,
  loadUser,
  mfaChallenge,
  mfaVerify,
  passkeyOptions,
  regenerateRecoveryCodes,
  removeFactor,
  removePassword,
  renameFactor,
  renameSession,
  revokeAllSessions,
  revokeOwnSession,
  sendStepUpCode,
  sessionDto,
  setDefaultFactor,
  setPassword,
  signInPasskey,
  smsEnrollStart,
  smsEnrollVerify,
  stepUp,
  stepUpOptions,
  totpEnrollStart,
  totpEnrollVerify,
  updateProfile,
  webauthnRegisterFinish,
  webauthnRegisterStart,
  requireStepUp,
  pollMagicLink,
  reportNotMe,
  requestEmailChange,
  requestMagicLink,
  requestPasswordReset,
  revertEmailChange,
  resendVerification,
  signInPassword,
  signOut,
  signUp,
  unlockAccount,
  verifyEmail,
  type AuthRuntime,
  type RemovalGuard,
  type RequestInfo,
  type SignInResult,
  clearSessionCookie,
} from '@commerce/auth';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { OrgAccessEvaluator } from '../access/org-access.js';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { CommittedFailure, OperationHandlers, type OperationContext } from '../gateway/handlers.js';

export const AUTH_RUNTIME = Symbol('AUTH_RUNTIME');
export const ORG_ACCESS = Symbol('ORG_ACCESS');

function requestInfo(context: OperationContext): RequestInfo {
  return {
    client: { ip: context.request.ip, userAgent: context.request.userAgent },
    cookieHeader: context.request.cookieHeader,
    requestId: context.requestId,
  };
}

/** The answer of every primary sign-in: a session, or the second factor to finish first (§8.1). */
function signInBody(result: SignInResult) {
  if (result.status === 'mfa_required') {
    return {
      status: result.status,
      mfa_token: result.mfaToken,
      mfa_token_expires_at: result.mfaTokenExpiresAt.toISOString(),
      factors: result.factors,
      default_factor_id: result.defaultFactorId,
      recovery_code_available: result.recoveryCodeAvailable,
      challenge: result.challenge,
    };
  }
  return {
    status: result.status,
    session_id: encodePublicId('ses', result.sessionId),
    session_expires_at: result.sessionExpiresAt.toISOString(),
    csrf_token: result.csrfToken,
    ...(result.returnTo === undefined ? {} : { return_to: result.returnTo }),
  };
}

function setCookies(context: OperationContext, cookies: readonly string[]): void {
  for (const cookie of cookies) context.response.append('Set-Cookie', cookie);
}

function sessionOf(context: OperationContext): { id: string; userId: string } {
  const session = context.principal.session;
  if (!session) throw new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  return session;
}

/** Decodes a public id of the caller's own resource; a malformed one is simply not found. */
function rawId(prefix: string, publicId: string): string {
  const id = decodePublicId(prefix, publicId);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

/**
 * A wrong code must leave its trace (the attempt counter, the failure event), so a refusal commits
 * and then fails (§8.1), like a refused sign-in.
 */
async function committingFailures<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError) throw new CommittedFailure(error);
    throw error;
  }
}

/** BR-F01-34: the organizations whose MFA requirement has passed its grace period for the user. */
const requiredMfaGuard: RemovalGuard = {
  async organizationsRequiringMfa(userId) {
    const rows = await db.execute<{ name: string }>(sql`
      select o.name
        from scope_resolution.member_security_of_user(${userId}::uuid) m
        join organization o on o.id = m.organization_id
       where m.status = 'active' and o.mfa_required and o.status <> 'deleted'
         and coalesce(o.mfa_required_since, m.joined_at) + make_interval(days => o.mfa_grace_period_days) <= now()`);
    return rows.rows.map((row) => row.name);
  },
};

/**
 * Binds the F01.1 operations (declared in `@commerce/contracts`, `operations/auth.ts`) to the
 * flows of `@commerce/auth`. The handlers only translate: the rules live in the flows.
 */
@Module({})
export class IdentityModule implements OnModuleInit {
  static forRoot(runtime: AuthRuntime, orgAccess?: OrgAccessEvaluator): DynamicModule {
    return {
      module: IdentityModule,
      providers: [
        { provide: AUTH_RUNTIME, useValue: runtime },
        { provide: ORG_ACCESS, useValue: orgAccess ?? null },
      ],
    };
  }

  constructor(
    private readonly handlers: OperationHandlers,
    @Inject(AUTH_RUNTIME) private readonly runtime: AuthRuntime,
    @Inject(ORG_ACCESS) private readonly orgAccess: OrgAccessEvaluator | null,
  ) {}

  onModuleInit(): void {
    const { handlers, runtime, orgAccess } = this;

    handlers.implement(authSignUp, async (input, context) => {
      const result = await signUp(
        runtime,
        {
          email: input.email,
          password: input.password,
          fullName: input.full_name,
          termsVersion: input.terms_version,
          marketingOptIn: input.marketing_opt_in,
          dashboardLanguage: input.dashboard_language,
          timezone: input.timezone,
          captchaToken: input.captcha_token,
        },
        requestInfo(context),
      );
      setCookies(context, result.cookies);
      return { status: result.status };
    });

    handlers.implement(authResendVerification, async (input, context) => {
      const result = await resendVerification(runtime, input, requestInfo(context));
      setCookies(context, result.cookies);
      return { ok: result.ok };
    });

    handlers.implement(authVerifyEmail, async (input, context) => {
      const result = await verifyEmail(runtime, input, requestInfo(context));
      setCookies(context, result.cookies);
      if (!result.signedIn) return { status: result.status, signed_in: false };
      return {
        status: result.status,
        signed_in: true,
        session_id: encodePublicId('ses', result.sessionId),
        session_expires_at: result.sessionExpiresAt.toISOString(),
        csrf_token: result.csrfToken,
      };
    });

    handlers.implement(authSignInPassword, async (input, context) => {
      const result = await signInPassword(
        runtime,
        {
          email: input.email,
          password: input.password,
          remember: input.remember,
          captchaToken: input.captcha_token,
        },
        requestInfo(context),
      );
      // A refusal commits its security event, then fails (F01 §8.1).
      if (!result.ok) throw new CommittedFailure(result.error);
      setCookies(context, result.result.cookies);
      return signInBody(result.result);
    });

    handlers.implement(authUnlock, async (input, context) => {
      const result = await unlockAccount(runtime, input, requestInfo(context));
      return { ok: result.ok };
    });

    handlers.implement(authSignOut, async (_input, context) => {
      const session = context.principal.session;
      if (!session) throw new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
      const result = await signOut(
        runtime,
        { userId: session.userId, sessionId: session.id },
        requestInfo(context),
      );
      setCookies(context, result.cookies);
      return { ok: result.ok };
    });

    handlers.implement(authPasswordResetRequest, async (input, context) => {
      const result = await requestPasswordReset(
        runtime,
        { email: input.email, captchaToken: input.captcha_token },
        requestInfo(context),
      );
      return { ok: result.ok };
    });

    handlers.implement(authPasswordResetComplete, async (input, context) => {
      const result = await completePasswordReset(
        runtime,
        { token: input.token, newPassword: input.new_password },
        requestInfo(context),
      );
      return { ok: result.ok };
    });

    handlers.implement(authReportNotMe, async (input, context) => {
      const result = await reportNotMe(runtime, input, requestInfo(context));
      return { ok: result.ok, next: result.next };
    });

    handlers.implement(authMagicLinkRequest, async (input, context) => {
      const result = await requestMagicLink(
        runtime,
        { email: input.email, returnTo: input.return_to, captchaToken: input.captcha_token },
        requestInfo(context),
      );
      setCookies(context, result.cookies);
      return { ok: result.ok, request_id: result.requestId };
    });

    handlers.implement(authMagicLinkConsume, async (input, context) => {
      const result = await consumeMagicLink(
        runtime,
        { token: input.token, action: input.action },
        requestInfo(context),
      );
      setCookies(context, result.cookies);
      if (result.status === 'approval_required') {
        return {
          status: result.status,
          requester: {
            ip: result.requester.ip,
            user_agent: result.requester.userAgent,
            requested_at: result.requester.requestedAt.toISOString(),
          },
        };
      }
      if (result.status === 'approved_other_device' || result.status === 'declined') {
        return { status: result.status };
      }
      return signInBody(result);
    });

    handlers.implement(authMagicLinkPoll, async (input, context) => {
      const result = await pollMagicLink(
        runtime,
        { requestId: input.request_id },
        requestInfo(context),
      );
      setCookies(context, result.cookies);
      if (result.status === 'pending' || result.status === 'expired') {
        return { status: result.status };
      }
      return signInBody(result);
    });

    handlers.implement(authEmailChangeConfirm, async (input, context) => {
      const result = await confirmEmailChange(runtime, input, requestInfo(context));
      return { ok: result.ok };
    });

    handlers.implement(authEmailChangeRevert, async (input, context) => {
      const result = await revertEmailChange(runtime, input, requestInfo(context));
      return { ok: result.ok, next: result.next };
    });

    handlers.implement(meChangeEmail, async (input, context) => {
      const session = context.principal.session;
      if (!session) throw new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
      return requestEmailChange(
        runtime,
        { session, newEmail: input.new_email },
        requestInfo(context),
      );
    });

    // ---- F01.5 MFA at sign-in ------------------------------------------------------------------

    handlers.implement(authMfaChallenge, async (input, context) =>
      mfaChallenge(
        runtime,
        { mfaToken: input.mfa_token, factorId: input.factor_id },
        requestInfo(context),
      ),
    );

    handlers.implement(authMfaVerify, async (input, context) => {
      const outcome = await mfaVerify(
        runtime,
        {
          mfaToken: input.mfa_token,
          method: input.method,
          code: input.code,
          challengeId: input.challenge_id,
          assertion: input.assertion,
        },
        requestInfo(context),
      );
      if (!outcome.ok) throw new CommittedFailure(outcome.error);
      setCookies(context, outcome.result.cookies);
      return {
        ...signInBody(outcome.result),
        ...(outcome.result.recoveryCodesRemaining === undefined
          ? {}
          : { recovery_codes_remaining: outcome.result.recoveryCodesRemaining }),
      };
    });

    handlers.implement(authPasskeyOptions, async (_input, context) =>
      passkeyOptions(runtime, requestInfo(context)),
    );

    handlers.implement(authSignInPasskey, async (input, context) => {
      const outcome = await signInPasskey(
        runtime,
        { challengeId: input.challenge_id, assertion: input.assertion, remember: input.remember },
        requestInfo(context),
      );
      if (!outcome.ok) throw new CommittedFailure(outcome.error);
      setCookies(context, outcome.result.cookies);
      return signInBody(outcome.result);
    });

    handlers.implement(authStepUpApprove, async (input, context) =>
      approveStepUp(runtime, sessionOf(context), input.approval_ref),
    );

    // ---- F01.7 the current user ----------------------------------------------------------------

    handlers.implement(meGet, async (_input, context) =>
      getMe(runtime, sessionOf(context).userId).then((user) => ({
        ...user,
        // The dashboard reads the CSRF token again after a page reload (06 AU-13).
        csrf_token: context.principal.session?.csrfToken ?? null,
      })),
    );

    handlers.implement(meUpdateProfile, async (input, context) => {
      const session = sessionOf(context);
      await updateProfile(
        runtime,
        session.userId,
        {
          fullName: input.full_name,
          phone: input.phone,
          locale: input.locale,
          dashboardLanguage: input.dashboard_language,
          timezone: input.timezone,
          dateFormat: input.date_format,
          marketingOptIn: input.marketing_opt_in,
          expectedVersion: input.expected_version,
        },
        requestInfo(context),
      );
      return getMe(runtime, session.userId);
    });

    handlers.implement(meChangePassword, async (input, context) => {
      await committingFailures(() =>
        changePassword(
          runtime,
          sessionOf(context),
          { currentPassword: input.current_password, newPassword: input.new_password },
          requestInfo(context),
        ),
      );
      return { ok: true as const };
    });

    handlers.implement(meSetPassword, async (input, context) => {
      await setPassword(
        runtime,
        sessionOf(context),
        { newPassword: input.new_password },
        requestInfo(context),
      );
      return { ok: true as const };
    });

    handlers.implement(meRemovePassword, async (_input, context) => {
      await removePassword(runtime, sessionOf(context), requestInfo(context));
      return { ok: true as const };
    });

    // ---- §8.13 step-up -------------------------------------------------------------------------

    handlers.implement(meStepUpOptions, async (_input, context) =>
      stepUpOptions(runtime, sessionOf(context), requestInfo(context)),
    );

    handlers.implement(meStepUpSendCode, async (_input, context) =>
      sendStepUpCode(runtime, sessionOf(context), requestInfo(context)),
    );

    handlers.implement(meStepUp, async (input, context) => {
      const outcome = await stepUp(
        runtime,
        sessionOf(context),
        {
          method: input.method,
          password: input.password,
          code: input.code,
          challengeId: input.challenge_id,
          assertion: input.assertion,
        },
        requestInfo(context),
      );
      if (!outcome.ok) throw new CommittedFailure(outcome.error);
      return { reauthenticated_at: outcome.reauthenticatedAt.toISOString(), aal: outcome.aal };
    });

    // ---- F01.5 factors -------------------------------------------------------------------------

    handlers.implement(meMfaTotpEnrollStart, async (_input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      return totpEnrollStart(runtime, await loadUser(session.userId));
    });

    handlers.implement(meMfaTotpEnrollVerify, async (input, context) => {
      const session = sessionOf(context);
      return committingFailures(async () =>
        totpEnrollVerify(
          runtime,
          await loadUser(session.userId),
          { factorId: rawId('mfa', input.factor_id), code: input.code, name: input.name },
          requestInfo(context),
        ),
      );
    });

    handlers.implement(meMfaWebauthnRegisterStart, async (input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      return webauthnRegisterStart(
        runtime,
        await loadUser(session.userId),
        input.kind,
        requestInfo(context),
      );
    });

    handlers.implement(meMfaWebauthnRegisterFinish, async (input, context) => {
      const session = sessionOf(context);
      return webauthnRegisterFinish(
        runtime,
        await loadUser(session.userId),
        { challengeId: input.challenge_id, credential: input.credential, name: input.name },
        requestInfo(context),
      );
    });

    handlers.implement(meMfaSmsEnrollStart, async (input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      return smsEnrollStart(
        runtime,
        await loadUser(session.userId),
        input.phone,
        requestInfo(context),
      );
    });

    handlers.implement(meMfaSmsEnrollVerify, async (input, context) => {
      const session = sessionOf(context);
      return committingFailures(async () =>
        smsEnrollVerify(
          runtime,
          await loadUser(session.userId),
          { factorId: rawId('mfa', input.factor_id), code: input.code },
          requestInfo(context),
        ),
      );
    });

    handlers.implement(meMfaRenameFactor, async (input, context) =>
      renameFactor(sessionOf(context).userId, rawId('mfa', input.factor_id), input.name),
    );

    handlers.implement(meMfaSetDefaultFactor, async (input, context) => {
      await setDefaultFactor(sessionOf(context).userId, rawId('mfa', input.factor_id));
      return { ok: true as const };
    });

    handlers.implement(meMfaRemoveFactor, async (input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      await removeFactor(
        runtime,
        await loadUser(session.userId),
        rawId('mfa', input.factor_id),
        session.id,
        requiredMfaGuard,
        requestInfo(context),
      );
      return { ok: true as const };
    });

    handlers.implement(meRecoveryCodesRegenerate, async (_input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      return regenerateRecoveryCodes(
        runtime,
        await loadUser(session.userId),
        session.id,
        requestInfo(context),
      );
    });

    // ---- F01.6 sessions and devices ------------------------------------------------------------

    handlers.implement(meSessionsList, async (_input, context) => {
      const session = sessionOf(context);
      return { items: await listSessions(runtime, session.userId, session.id) };
    });

    handlers.implement(meSessionsRename, async (input, context) => {
      const session = sessionOf(context);
      return renameSession(runtime, {
        userId: session.userId,
        sessionId: rawId('ses', input.session_id),
        currentSessionId: session.id,
        deviceName: input.device_name,
      });
    });

    handlers.implement(meSessionsRevoke, async (input, context) => {
      const session = sessionOf(context);
      const target = rawId('ses', input.session_id);
      await revokeOwnSession(
        runtime,
        { userId: session.userId, sessionId: target, currentSessionId: session.id },
        requestInfo(context),
      );
      // Signing out the session in use clears its cookie (BR-F01-41).
      if (target === session.id) setCookies(context, [clearSessionCookie(runtime)]);
      return { ok: true as const };
    });

    handlers.implement(meSessionsRevokeAll, async (input, context) => {
      const session = sessionOf(context);
      await requireStepUp(runtime, session);
      const user = await loadUser(session.userId);
      const count = await revokeAllSessions(
        runtime,
        {
          userId: user.id,
          email: user.email,
          locale: user.dashboard_language,
          currentSessionId: session.id,
          includeCurrent: input.include_current,
        },
        requestInfo(context),
      );
      if (input.include_current) setCookies(context, [clearSessionCookie(runtime)]);
      return { revoked_count: count };
    });

    handlers.implement(meSecurityEventsList, async (input, context) => {
      const page = await listSecurityEvents({
        userId: sessionOf(context).userId,
        first: input.first,
        after: input.after,
        types: input.type,
        since: input.since ? new Date(input.since) : undefined,
        until: input.until ? new Date(input.until) : undefined,
      });
      return { items: page.rows.map(eventDto), next_cursor: page.nextCursor };
    });

    handlers.implement(meSwitchOrganization, async (input, context) => {
      const session = sessionOf(context);
      const organizationId = rawId('org', input.organization_id);
      const result = orgAccess
        ? await orgAccess.evaluate(
            {
              sessionId: session.id,
              userId: session.userId,
              organizationId,
              clientIp: context.request.ip,
            },
            { fresh: true },
          )
        : ({ ok: true, warnings: [], breakGlass: false, ssoConnectionId: null } as const);
      if (!result.ok) {
        // A stranger learns nothing; a member is told what stands in the way.
        if (result.denial.code === 'NOT_FOUND') throw new ApiError({ code: 'NOT_FOUND' });
        return {
          active_organization_id: null,
          access: {
            ok: false,
            code: result.denial.code,
            details: result.denial.details,
            warnings: [],
          },
        };
      }
      await db
        .update(schema.userSession)
        .set({ active_organization_id: organizationId })
        .where(eq(schema.userSession.id, session.id));
      return {
        active_organization_id: encodePublicId('org', organizationId),
        access: {
          ok: true,
          code: null,
          details: null,
          warnings: result.warnings.map((w) => ({
            code: w.code,
            deadline: w.deadline.toISOString(),
          })),
        },
      };
    });

    // ---- F01.8 organization security views -----------------------------------------------------

    handlers.implement(orgMembersSecurityList, async (input, context) =>
      listMembersSecurity(runtime, {
        organizationId: context.principal.organizationId,
        first: input.first,
        after: input.after,
        withoutMfa: input.without_mfa,
      }),
    );

    handlers.implement(orgSecurityEventsList, async (input, context) => {
      const page = await listSecurityEvents({
        organizationId: context.principal.organizationId,
        first: input.first,
        after: input.after,
        types: input.type,
        since: input.since ? new Date(input.since) : undefined,
        until: input.until ? new Date(input.until) : undefined,
      });
      const userIds = [
        ...new Set(page.rows.flatMap((r) => (r.user_account_id ? [r.user_account_id] : []))),
      ];
      const users =
        userIds.length === 0
          ? []
          : await db
              .select({ id: schema.userAccount.id, email: schema.userAccount.email })
              .from(schema.userAccount)
              .where(inArray(schema.userAccount.id, userIds));
      return {
        items: page.rows.map((row) => ({
          ...eventDto(row),
          user_id: row.user_account_id ? encodePublicId('usr', row.user_account_id) : null,
          user_email: users.find((u) => u.id === row.user_account_id)?.email ?? null,
        })),
        next_cursor: page.nextCursor,
      };
    });
  }
}
