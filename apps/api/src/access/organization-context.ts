import { ApiError, decodePublicId } from '@commerce/contracts';
import { db, eq, runInScope, schema } from '@commerce/db';
import type {
  AuthRequest,
  Authenticator,
  EnvironmentResolver,
  Principal,
} from '../gateway/ports.js';
import { NO_ORGANIZATION_ID } from '../gateway/ports.js';
import { grantCodes } from './grant.js';
import type { AccessResolver } from './resolver.js';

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
  ) {}

  async authenticate(request: AuthRequest): Promise<Principal> {
    const principal = await this.inner.authenticate(request);
    const reference = headerOf(request, ORGANIZATION_HEADER);
    const environmentReference = headerOf(request, ENVIRONMENT_HEADER);
    if (
      (reference === undefined && environmentReference === undefined) ||
      principal.session === undefined ||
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
    return {
      ...principal,
      organizationId,
      permissions: grantCodes(grant),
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
