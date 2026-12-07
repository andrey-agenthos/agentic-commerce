import { ApiError } from '@commerce/contracts';
import { db, runInScope, schema, sql } from '@commerce/db';
import {
  NO_ORGANIZATION_ID,
  type AuthRequest,
  type Authenticator,
  type Principal,
} from '../gateway/ports.js';
import { normalizeOrigin } from './network.js';
import type { ApiKeyOptions } from './ports.js';
import { hashToken, parseToken } from './token.js';

const LAST_USED_INTERVAL_MS = 60_000;

function unauthenticated(reason: string): ApiError {
  return new ApiError({ code: 'UNAUTHENTICATED', details: { reason } });
}

function header(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Authenticates personal access tokens (`upt_`, F04.4). A token belongs to a user, not to an
 * organization, so the principal it yields has none: `OrganizationContextAuthenticator` adds the
 * organization from `X-Organization` or the environment and intersects the user's permissions with
 * the token's limits. Everything else falls through to `inner`.
 */
export class PersonalTokenAuthenticator implements Authenticator {
  readonly #lastWrite = new Map<string, number>();

  constructor(
    private readonly inner: Authenticator,
    private readonly options: ApiKeyOptions,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async authenticate(request: AuthRequest): Promise<Principal> {
    const authorization = header(request, 'authorization');
    const match = authorization === undefined ? null : /^Bearer\s+(upt_\S+)$/i.exec(authorization);
    if (!match) return this.inner.authenticate(request);
    const token = match[1] as string;
    if (parseToken(token)?.kind !== 'personal') throw unauthenticated('malformed_token');

    const hash = hashToken(token, this.options.pepper.secret);
    const row = await runInScope({ kind: 'platform' }, async () => {
      const rows = await db
        .select({ token: schema.personalAccessToken, userStatus: schema.userAccount.status })
        .from(schema.personalAccessToken)
        .innerJoin(
          schema.userAccount,
          sql`${schema.userAccount.id} = ${schema.personalAccessToken.user_account_id}`,
        )
        .where(sql`${schema.personalAccessToken.secret_hash} = ${hash}`)
        .limit(1);
      return rows[0];
    });
    if (!row) throw unauthenticated('invalid_token');
    const pat = row.token;
    if (pat.status === 'revoked') throw unauthenticated('token_revoked');
    if (pat.status === 'expired' || pat.expires_at.getTime() <= this.now().getTime()) {
      throw unauthenticated('token_expired');
    }
    if (row.userStatus !== 'active') throw unauthenticated('invalid_token');

    // BR-F04-11: a personal token sent by a browser from any origin but the dashboard's is refused.
    const origin = header(request, 'origin');
    if (origin !== undefined) {
      const normalized = normalizeOrigin(origin);
      if (!normalized || !this.options.dashboardOrigins.includes(normalized)) {
        throw new ApiError({ code: 'ORIGIN_NOT_ALLOWED', details: { origin } });
      }
    }
    this.recordUse(pat.id, request.ip);

    return {
      actor: { type: 'user', id: pat.user_account_id },
      organizationId: NO_ORGANIZATION_ID,
      environmentId: null,
      environmentAccess: [],
      permissions: new Set(),
      personalToken: {
        id: pat.id,
        organizationIds: pat.organization_ids,
        environmentIds: pat.environment_ids,
        permissions: pat.permissions,
        readOnly: pat.read_only,
      },
    };
  }

  /** `last_used_*` at most once a minute per token, off the request's path (BR-F04-09). */
  private recordUse(id: string, ip: string): void {
    const at = this.now().getTime();
    const previous = this.#lastWrite.get(id);
    if (previous !== undefined && at - previous < LAST_USED_INTERVAL_MS) return;
    this.#lastWrite.set(id, at);
    if (this.#lastWrite.size > 10_000) this.#lastWrite.clear();
    void runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.personalAccessToken)
        .set({ last_used_at: new Date(at), last_used_ip: ip })
        .where(sql`${schema.personalAccessToken.id} = ${id}`),
    ).catch(() => {
      this.#lastWrite.delete(id);
    });
  }
}
