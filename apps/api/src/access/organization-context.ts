import { ApiError, decodePublicId } from '@commerce/contracts';
import { db, eq, runInScope, schema } from '@commerce/db';
import type { AuthRequest, Authenticator, Principal } from '../gateway/ports.js';
import { NO_ORGANIZATION_ID } from '../gateway/ports.js';
import { grantCodes } from './grant.js';
import type { AccessResolver } from './resolver.js';

export const ORGANIZATION_HEADER = 'x-organization';

function headerOf(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Gives a dashboard session its organization (F02, 06 TN-08). The dashboard sends
 * `X-Organization: <org_… id or slug>` on organization operations; the user must be an active
 * member, and the principal then carries the organization and the organization-level permission
 * codes of the member. A stranger (or a suspended member) gets NOT_FOUND, like a missing
 * organization. Requests without the header keep the permission-less session principal, which is
 * all `organization.list_mine`, `organization.create` and the switchers need.
 */
export class OrganizationContextAuthenticator implements Authenticator {
  constructor(
    private readonly inner: Authenticator,
    private readonly access: AccessResolver,
  ) {}

  async authenticate(request: AuthRequest): Promise<Principal> {
    const principal = await this.inner.authenticate(request);
    const reference = headerOf(request, ORGANIZATION_HEADER);
    if (
      reference === undefined ||
      principal.session === undefined ||
      principal.organizationId !== NO_ORGANIZATION_ID ||
      principal.actor.id === null
    ) {
      return principal;
    }
    const organizationId = await this.resolve(reference);
    if (organizationId === undefined) throw new ApiError({ code: 'NOT_FOUND' });
    const grant = await this.access.effectivePermissions(principal.actor.id, organizationId);
    if (grant.size === 0) throw new ApiError({ code: 'NOT_FOUND' });
    return { ...principal, organizationId, permissions: grantCodes(grant) };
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
