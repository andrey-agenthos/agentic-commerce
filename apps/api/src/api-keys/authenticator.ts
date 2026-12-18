import { ApiError } from '@commerce/contracts';
import { db, runInScope, schema, sql } from '@commerce/db';
import type { AuthRequest, Authenticator, Principal } from '../gateway/ports.js';
import { ipInAllowlist, normalizeOrigin } from './network.js';
import type { ApiKeyOptions, PermissionCatalog } from './ports.js';
import { hashToken, parseToken } from './token.js';

export const LAST_USED_INTERVAL_MS = 60_000;

type ResolvedKey = {
  id: string;
  organization_id: string;
  environment_id: string | null;
  status: string;
  expires_at: Date | null;
  overlap_ends_at: Date | null;
};

function unauthenticated(reason: string): ApiError {
  return new ApiError({ code: 'UNAUTHENTICATED', details: { reason } });
}

function header(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** The token a request presents: `Authorization: Bearer`, or `X-Publishable-Key` on the storefront (9.3). */
function presentedToken(request: AuthRequest): string | undefined {
  const authorization = header(request, 'authorization');
  if (authorization !== undefined) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization);
    if (!match) throw unauthenticated('malformed_token');
    return match[1];
  }
  return header(request, 'x-publishable-key');
}

/**
 * Writes `last_used_*` at most once per minute per key and never on the request's path (BR-F04-09).
 * The throttle is per process, so with several API instances a key is written at most once per
 * minute per instance, which still bounds the write rate.
 */
export class LastUsedRecorder {
  readonly #lastWrite = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  record(
    key: { id: string; organizationId: string },
    ip: string,
    userAgent: string | undefined,
  ): void {
    const at = this.now();
    const previous = this.#lastWrite.get(key.id);
    if (previous !== undefined && at - previous < LAST_USED_INTERVAL_MS) return;
    this.#lastWrite.set(key.id, at);
    if (this.#lastWrite.size > 10_000) this.#lastWrite.clear();
    void runInScope({ kind: 'organization', organizationId: key.organizationId }, () =>
      db
        .update(schema.apiKey)
        .set({
          last_used_at: new Date(at),
          last_used_ip: ip,
          last_used_user_agent: userAgent?.slice(0, 256) ?? null,
        })
        .where(sql`${schema.apiKey.id} = ${key.id}`),
    ).catch(() => {
      // Best effort: a failed write is retried by the next request after the interval.
      this.#lastWrite.delete(key.id);
    });
  }
}

/**
 * Authenticates environment API keys (F04.2): secret, restricted and publishable, and organization
 * keys (F04.4). Personal tokens are the `PersonalTokenAuthenticator`'s; OAuth tokens follow in F04.12.
 */
export class ApiKeyAuthenticator implements Authenticator {
  readonly #recorder: LastUsedRecorder;

  constructor(
    private readonly options: ApiKeyOptions,
    private readonly catalog: PermissionCatalog,
    private readonly now: () => Date = () => new Date(),
    recorder?: LastUsedRecorder,
  ) {
    this.#recorder = recorder ?? new LastUsedRecorder(() => this.now().getTime());
  }

  async authenticate(request: AuthRequest): Promise<Principal> {
    const token = presentedToken(request);
    if (token === undefined) throw unauthenticated('missing');
    const parsed = parseToken(token);
    if (!parsed) throw unauthenticated('malformed_token');
    // Personal tokens are the PersonalTokenAuthenticator's (F04.4); it runs before this one.
    if (parsed.kind === 'personal') throw unauthenticated('invalid_token');

    // Finding the key establishes the scope, so it cannot run in one (06 TN-09).
    const resolved = await this.resolve(token, parsed.kind === 'publishable');
    if (!resolved) throw unauthenticated('invalid_token');
    this.assertUsable(resolved);

    const key = await runInScope(
      { kind: 'organization', organizationId: resolved.organization_id },
      async () => {
        const rows = await db
          .select()
          .from(schema.apiKey)
          .where(sql`${schema.apiKey.id} = ${resolved.id}`)
          .limit(1);
        return rows[0];
      },
    );
    if (!key) throw unauthenticated('invalid_token');
    if (key.environment_id === null) return this.authenticateOrganizationKey(request, key);
    // A key works in its own environment only; an unknown one looks like any invalid token.
    if (request.environment && request.environment.id !== key.environment_id) {
      throw unauthenticated('invalid_token');
    }

    const origin = header(request, 'origin');
    if (key.kind === 'publishable') {
      if (request.surface !== 'storefront') {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { reason: 'publishable_key_admin_call', missing_permissions: [] },
        });
      }
      this.assertPublishableOrigin(origin, key.allowed_origins);
    } else {
      this.assertSecretOrigin(origin);
      if (!ipInAllowlist(request.ip, key.ip_allowlist)) {
        throw new ApiError({ code: 'IP_NOT_ALLOWED', details: { ip: request.ip } });
      }
    }

    this.#recorder.record(
      { id: key.id, organizationId: key.organization_id },
      request.ip,
      header(request, 'user-agent'),
    );
    const permissions =
      key.kind === 'secret'
        ? this.catalog.environmentPermissions()
        : key.kind === 'restricted'
          ? new Set(key.permissions ?? [])
          : new Set<string>();
    return {
      actor: { type: 'api_key', id: key.id },
      credentialType: key.kind,
      organizationId: key.organization_id,
      environmentId: key.environment_id,
      environmentAccess: [key.environment_id],
      permissions,
      ...(key.api_version ? { pinnedApiVersion: key.api_version } : {}),
      ...(key.server_rate_per_second !== null && {
        serverRatePerSecond: key.server_rate_per_second,
      }),
    };
  }

  /**
   * An organization key (F04.4, 8.3): its own permissions on the organization surface, and inside
   * the environments it lists, with `X-Environment`, the environment permissions it was granted.
   * The gateway checks the environment against `environmentAccess` (BR-F04-48).
   */
  private authenticateOrganizationKey(
    request: AuthRequest,
    key: typeof schema.apiKey.$inferSelect,
  ): Principal {
    if (key.kind !== 'org_secret') throw unauthenticated('invalid_token');
    this.assertSecretOrigin(header(request, 'origin'));
    if (!ipInAllowlist(request.ip, key.ip_allowlist)) {
      throw new ApiError({ code: 'IP_NOT_ALLOWED', details: { ip: request.ip } });
    }
    this.#recorder.record(
      { id: key.id, organizationId: key.organization_id },
      request.ip,
      header(request, 'user-agent'),
    );
    const environments = key.environment_ids ?? [];
    return {
      actor: { type: 'api_key', id: key.id },
      credentialType: 'org_secret',
      organizationId: key.organization_id,
      environmentId: null,
      environmentAccess: environments,
      permissions: new Set([
        ...(key.permissions ?? []),
        ...(environments.length > 0 ? (key.env_permissions ?? []) : []),
      ]),
    };
  }

  private async resolve(token: string, publishable: boolean): Promise<ResolvedKey | undefined> {
    const result = await runInScope({ kind: 'platform' }, () =>
      publishable
        ? db.execute<ResolvedKey>(
            sql`select * from scope_resolution.api_key_by_publishable_token(${token})`,
          )
        : db.execute<ResolvedKey>(
            sql`select * from scope_resolution.api_key_by_hash(${hashToken(token, this.options.pepper.secret)}::bytea)`,
          ),
    );
    const row = result.rows[0];
    // Raw SQL returns timestamps as text; the typed queries below return Dates.
    return (
      row && {
        ...row,
        expires_at: row.expires_at && new Date(row.expires_at),
        overlap_ends_at: row.overlap_ends_at && new Date(row.overlap_ends_at),
      }
    );
  }

  /** Revoked, expired and past-overlap keys are refused with the reason a developer can act on. */
  private assertUsable(key: ResolvedKey): void {
    const now = this.now().getTime();
    if (key.status === 'revoked') throw unauthenticated('token_revoked');
    if (key.status === 'expired') throw unauthenticated('token_expired');
    if (key.expires_at && key.expires_at.getTime() <= now) throw unauthenticated('token_expired');
    if (
      key.status === 'rolling_expiry' &&
      key.overlap_ends_at &&
      key.overlap_ends_at.getTime() <= now
    ) {
      throw unauthenticated('token_revoked');
    }
  }

  /** BR-F04-11: a secret key sent by a browser from any origin but the dashboard's is refused. */
  private assertSecretOrigin(origin: string | undefined): void {
    if (origin === undefined) return;
    const normalized = normalizeOrigin(origin);
    if (normalized && this.options.dashboardOrigins.includes(normalized)) return;
    throw new ApiError({ code: 'ORIGIN_NOT_ALLOWED', details: { origin } });
  }

  /** Empty, missing or `*` allows any origin; otherwise the origin must be listed (8.3). */
  private assertPublishableOrigin(
    origin: string | undefined,
    allowed: readonly string[] | null,
  ): void {
    if (origin === undefined || !allowed || allowed.length === 0 || allowed.includes('*')) return;
    const normalized = normalizeOrigin(origin);
    if (normalized && allowed.includes(normalized)) return;
    throw new ApiError({ code: 'ORIGIN_NOT_ALLOWED', details: { origin } });
  }
}
