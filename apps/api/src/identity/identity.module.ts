import {
  ApiError,
  authResendVerification,
  authSignInPassword,
  authSignOut,
  authSignUp,
  authUnlock,
  authVerifyEmail,
  encodePublicId,
} from '@commerce/contracts';
import {
  resendVerification,
  signInPassword,
  signOut,
  signUp,
  unlockAccount,
  verifyEmail,
  type AuthRuntime,
  type RequestInfo,
} from '@commerce/auth';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { CommittedFailure, OperationHandlers, type OperationContext } from '../gateway/handlers.js';

export const AUTH_RUNTIME = Symbol('AUTH_RUNTIME');

function requestInfo(context: OperationContext): RequestInfo {
  return {
    client: { ip: context.request.ip, userAgent: context.request.userAgent },
    cookieHeader: context.request.cookieHeader,
    requestId: context.requestId,
  };
}

function setCookies(context: OperationContext, cookies: readonly string[]): void {
  for (const cookie of cookies) context.response.append('Set-Cookie', cookie);
}

/**
 * Binds the F01.1 operations (declared in `@commerce/contracts`, `operations/auth.ts`) to the
 * flows of `@commerce/auth`. The handlers only translate: the rules live in the flows.
 */
@Module({})
export class IdentityModule implements OnModuleInit {
  static forRoot(runtime: AuthRuntime): DynamicModule {
    return {
      module: IdentityModule,
      providers: [{ provide: AUTH_RUNTIME, useValue: runtime }],
    };
  }

  constructor(
    private readonly handlers: OperationHandlers,
    @Inject(AUTH_RUNTIME) private readonly runtime: AuthRuntime,
  ) {}

  onModuleInit(): void {
    const { handlers, runtime } = this;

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
      setCookies(context, result.cookies);
      return {
        status: result.passwordChangeRequired
          ? ('password_change_required' as const)
          : ('signed_in' as const),
        session_id: encodePublicId('ses', result.sessionId),
        session_expires_at: result.sessionExpiresAt.toISOString(),
        csrf_token: result.csrfToken,
      };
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
  }
}
