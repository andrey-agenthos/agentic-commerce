import { ApiError, decodePublicId, expandImplied } from '@commerce/contracts';
import { db, eq, runInScope, schema } from '@commerce/db';
import type {
  AuthRequest,
  Authenticator,
  EnvironmentResolver,
  Principal,
} from '../gateway/ports.js';
import { NO_ORGANIZATION_ID } from '../gateway/ports.js';
import { grantCodes } from './grant.js';
import type { OrgAccessEvaluator } from './org-access.js';
import type { AccessResolver } from './resolver.js';

/** `/me`, `/me/...` and the pre-authentication `/auth/...` operations never wait for an organization's policy. */
function isAccountPath(path: string): boolean {
  return /\/(me|auth)(\/|$)/.test(path);
}

/** The token's ceiling (`permissions`, with what each implies) and `read_only` applied to the user's permissions. */
function narrow(
  held: ReadonlySet<string>,
  token: NonNullable<Principal['personalToken']>,
): ReadonlySet<string> {
  const ceiling = token.permissions ? expandImplied(token.permissions) : undefined;
  return new Set(
    [...held].filter(
      (code) => (!ceiling || ceiling.has(code)) && (!token.readOnly || code.endsWith(':read')),
    ),
  );
}

export const ORGANIZATION_HEADER = 'x-organization';
export const ENVIRONMENT_HEADER = 'x-environment';

function headerOf(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Gives a dashboard session its organization (F02, 06 TN-08). The dashboard sends
 * `X-Organization: <org_… id or slug>` on organization operations and `X-Environment: <env_… id>`
 * on Admin operations; the user must be an active member, and the principal then carries the
 * organization and the permission codes of the member: the organization-level ones, or, with an
 * environment, the effective set for that environment (§8.1, store and environment grants
 * included), which is what `dashboard:read` needs. The environment alone names its organization.
 * A stranger (or a suspended member) gets NOT_FOUND, like a missing organization or environment.
 * Requests with neither header keep the permission-less session principal, which is all
 * `organization.list_mine`, `organization.create` and `dashboard.switch_targets` need.
 */
export class OrganizationContextAuthenticator implements Authenticator {
  constructor(
    private readonly inner: Authenticator,
    private readonly access: AccessResolver,
    private readonly environments?: EnvironmentResolver,
    private readonly orgAccess?: OrgAccessEvaluator,
  ) {}

  async authenticate(request: AuthRequest): Promise<Principal> {
    const principal = await this.inner.authenticate(request);
    const reference = headerOf(request, ORGANIZATION_HEADER);
    const environmentReference = headerOf(request, ENVIRONMENT_HEADER);
    const token = principal.personalToken;
    // A personal token (F04.4) on an environment host is in that environment without a header.
    const hostEnvironment = token ? request.environment : null;
    if (
      (reference === undefined && environmentReference === undefined && !hostEnvironment) ||
      (principal.session === undefined && token === undefined) ||
      principal.organizationId !== NO_ORGANIZATION_ID ||
      principal.actor.id === null
    ) {
      return principal;
    }
    const userId = principal.actor.id;

    // The environment, when named, decides the organization too (the Admin surface sends no X-Organization).
    let environment: { id: string; storeId: string; kind: string; organizationId: string } | null =
      null;
    if (environmentReference !== undefined && this.environments) {
      const id = decodePublicId('env', environmentReference);
      const found = id === undefined ? null : await this.environments.byId(id);
      if (!found) throw new ApiError({ code: 'NOT_FOUND' });
      environment = found;
    } else if (hostEnvironment) {
      environment = hostEnvironment;
    }
    const organizationId =
      reference === undefined ? environment?.organizationId : await this.resolve(reference);
    if (organizationId === undefined) throw new ApiError({ code: 'NOT_FOUND' });
    if (environment && environment.organizationId !== organizationId) {
      throw new ApiError({ code: 'NOT_FOUND' });
    }
    const grant = await this.access.effectivePermissions(
      userId,
      organizationId,
      environment
        ? {
            storeId: environment.storeId,
            environment: {
              id: environment.id,
              store_id: environment.storeId,
              type: environment.kind,
            },
          }
        : {},
    );
    if (grant.size === 0) throw new ApiError({ code: 'NOT_FOUND' });
    // F01 §8.12: IP allowlist, SSO, MFA and the organization's session policy. The account and
    // enrolment screens (`me*`) stay reachable so a user can meet what the organization asks.
    if (this.orgAccess && principal.session && !isAccountPath(request.path)) {
      await this.orgAccess.require({
        sessionId: principal.session.id,
        userId,
        organizationId,
        clientIp: request.ip,
      });
    }
    let permissions: ReadonlySet<string> = grantCodes(grant);
    if (token) {
      // F04 §8.3: the user's permissions, narrowed to the organizations, environments and codes
      // the token was created with. The user's membership is read live, so removing the member
      // ends the token's access at once (BR-F04-12, AC-F04-45).
      if (token.organizationIds && !token.organizationIds.includes(organizationId)) {
        throw new ApiError({ code: 'NOT_FOUND' });
      }
      if (environment && token.environmentIds && !token.environmentIds.includes(environment.id)) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { reason: 'environment_not_allowed' },
        });
      }
      permissions = narrow(permissions, token);
    }
    return {
      ...principal,
      organizationId,
      permissions,
      // The grant was computed for this environment only.
      ...(environment ? { environmentAccess: [environment.id] } : {}),
    };
  }

  private async resolve(reference: string): Promise<string | undefined> {
    const id = decodePublicId('org', reference);
    return runInScope({ kind: 'platform' }, async () => {
      const rows = await db
        .select({ id: schema.organization.id, status: schema.organization.status })
        .from(schema.organization)
        .where(
          id === undefined
            ? eq(schema.organization.slug, reference)
            : eq(schema.organization.id, id),
        )
        .limit(1);
      const row = rows[0];
      return row && row.status !== 'deleted' ? row.id : undefined;
    });
  }
}
