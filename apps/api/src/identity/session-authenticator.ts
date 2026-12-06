import { ApiError } from '@commerce/contracts';
import { runInScope } from '@commerce/db';
import { safeEqual, validateSession, type AuthRuntime } from '@commerce/auth';
import type { AuthRequest, Authenticator, Principal } from '../gateway/ports.js';
import { NO_ORGANIZATION_ID } from '../gateway/ports.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function headerOf(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Authenticates the dashboard session cookie (06 §5.1, F01 §8.2). A request without the session
 * cookie goes to `fallback`, which is where API keys, PATs and OAuth tokens plug in (F04.2+).
 *
 * The principal of a session carries no organization and no permissions: which organization the
 * request acts on, and what the user may do there, is decided by `evaluate_org_access` and F02
 * (06 TN-08), which F02 adds in front of the handler.
 */
export class SessionAuthenticator implements Authenticator {
  constructor(
    private readonly runtime: AuthRuntime,
    private readonly fallback: Authenticator,
  ) {}

  async authenticate(request: AuthRequest): Promise<Principal> {
    const cookieHeader = headerOf(request, 'cookie');
    // The lookup runs before the request has a scope, so it opens its own platform scope.
    const session = await runInScope({ kind: 'platform' }, () =>
      validateSession(this.runtime, cookieHeader, { ip: request.ip, userAgent: null }),
    );
    if (session === null) return this.fallback.authenticate(request);

    if (!SAFE_METHODS.has(request.method.toUpperCase())) this.checkCsrf(request, session.csrfToken);

    return {
      actor: { type: 'user', id: session.userId },
      organizationId: NO_ORGANIZATION_ID,
      environmentId: null,
      environmentAccess: [],
      permissions: new Set(),
      session: {
        id: session.sessionId,
        userId: session.userId,
        ssoConnectionId: session.ssoConnectionId,
        csrfToken: session.csrfToken,
      },
      dashboardSession: true,
      mustChangePassword: session.mustChangePassword,
    };
  }

  /** 06 AU-13: an allowed `Origin` and the `X-CSRF-Token` of this session on every state-changing request. */
  private checkCsrf(request: AuthRequest, expected: string): void {
    const origin = headerOf(request, 'origin');
    if (origin === undefined || !this.runtime.allowedOrigins.includes(origin)) {
      throw new ApiError({ code: 'ORIGIN_NOT_ALLOWED' });
    }
    const token = headerOf(request, 'x-csrf-token');
    if (token === undefined || !safeEqual(token, expected)) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { reason: 'csrf_token_invalid' },
      });
    }
  }
}
