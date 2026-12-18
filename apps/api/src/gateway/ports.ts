import type { ActorType } from '@commerce/db';
import type { Surface } from '@commerce/contracts';

export type EnvironmentKind = 'production' | 'staging' | 'development' | 'sandbox';
export type EnvironmentStatus =
  | 'provisioning'
  | 'active'
  | 'maintenance'
  | 'suspended'
  | 'pending_deletion'
  | 'deleting'
  | 'deleted'
  | 'failed';

/** An environment as the gateway needs it. Ids are raw UUIDs; the API form is `env_<base62>`. */
export type ResolvedEnvironment = {
  id: string;
  organizationId: string;
  storeId: string;
  kind: EnvironmentKind;
  status: EnvironmentStatus;
  /** `developer_settings.default_api_version` (8.15); the latest version when unset. */
  defaultApiVersion?: string;
};

/**
 * Finds an environment before any scope exists, so it cannot run in one: F02.13 implements it
 * (`DatabaseEnvironmentResolver`) with the `scope_resolution` SECURITY DEFINER functions (06
 * TN-09). Return null for anything unknown; the gateway answers NOT_FOUND.
 */
export type EnvironmentResolver = {
  /** The environment served on a hostname: `{slug}.{region}.api.{platform}` (custom API domains arrive with F02.18). */
  byHost(hostname: string): Promise<ResolvedEnvironment | null>;
  byId(environmentId: string): Promise<ResolvedEnvironment | null>;
};

/** Who is calling and what they may do, as established by the credential's own row (06 TN-08). */
export type Principal = {
  actor: { type: ActorType; id: string | null };
  /** Set when `actor` is an `agent` (an MCP session): the credential's own actor, recorded next to it (03 R-18). */
  actingAs?: { type: ActorType; id: string | null };
  /** The kind of key behind an `api_key` actor, for the request log (F04 §5.18). */
  credentialType?: 'secret' | 'publishable' | 'restricted' | 'org_secret';
  organizationId: string;
  /** The environment the credential implies (environment keys, app tokens); null for org-level ones. */
  environmentId: string | null;
  /** Environments an org-level credential may select with `X-Environment`. */
  environmentAccess: 'all' | readonly string[];
  /** Effective permission codes (F04 §8.3, F02). */
  permissions: ReadonlySet<string>;
  /** `api_key.server_rate_per_second`: the key's server bucket rate (BR-F04-10b); unset = the plan rate. */
  serverRatePerSecond?: number;
  /** `api_key.api_version` or `app.api_version` (8.15). */
  pinnedApiVersion?: string;
  /** Set when the credential is a dashboard session cookie (F01, 06 §5); `actor.id` is the user. */
  session?: { id: string; userId: string; ssoConnectionId?: string | null; csrfToken?: string };
  /**
   * Set when the credential is a personal access token (F04.4): `actor.id` is the owning user. It
   * has no organization until `OrganizationContextAuthenticator` gives it one, and then acts with
   * the user's permissions narrowed by these limits (F04 §8.3).
   */
  personalToken?: {
    id: string;
    organizationIds: readonly string[] | null;
    environmentIds: readonly string[] | null;
    permissions: readonly string[] | null;
    readOnly: boolean;
  };
  /** A staff member's dashboard session (F01), as opposed to a key or token: it has its own rate-limit bucket (8.4). */
  dashboardSession?: boolean;
  /** F01 §8.4: the user's password was found in a breach; only the change-password operations work until it is changed. */
  mustChangePassword?: boolean;
};

/** `Principal.organizationId` of a credential that belongs to no organization (a dashboard session). */
export const NO_ORGANIZATION_ID = '00000000-0000-0000-0000-000000000000';

/** Who calls an operation with `access: 'public'` (F01.1): nobody, with no permissions. */
export const ANONYMOUS_PRINCIPAL: Principal = {
  actor: { type: 'system', id: null },
  organizationId: NO_ORGANIZATION_ID,
  environmentId: null,
  environmentAccess: [],
  permissions: new Set(),
};

export type AuthRequest = {
  method: string;
  /** Path without the query string. */
  path: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  surface: Surface;
  hostKind: 'environment' | 'organization';
  /** The environment the host implies; null on the organization host. */
  environment: ResolvedEnvironment | null;
  ip: string;
};

/**
 * Turns a credential into a Principal, or throws ApiError UNAUTHENTICATED (`details.reason`
 * per 9.3.2). F04.2 implements it for API keys, F04.4 for PATs and org keys, F04.12 for OAuth.
 */
export type Authenticator = {
  authenticate(request: AuthRequest): Promise<Principal>;
};

/**
 * Plan entitlements as the gateway reads them (03 S-03). F03 implements it over `plan_entitlement`
 * with the keys of F04 §14.2; until then `StarterEntitlements` answers nothing and the gateway
 * applies the Starter plan.
 */
export type EntitlementReader = {
  /** The numeric value of an entitlement key for the organization, or undefined when it has none. */
  number(organizationId: string, key: string): Promise<number | undefined>;
};
