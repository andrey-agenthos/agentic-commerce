import { customerError, encodePublicId, type SessionToken } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type {
  CustomerSessionPrincipal,
  CustomerTokenValidator,
  OperationContext,
} from '../gateway/handlers.js';
import { loadAccountSettings, type AccountSettings } from './account-settings.js';
import { recordTimeline } from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { cus } from './present.js';

// F14 §8.7 sessions: Better Auth creates the row and its opaque token inside the scoped
// transaction (06 AU-03); F14 sets the lifetimes, evicts beyond 50, detects new devices, slides
// the expiry on use and revokes.

type SessionRow = schema.CustomerSessionRow;
type RevokedReason = schema.CustomerSessionRevokedReason;

export const MAX_ACTIVE_SESSIONS = 50;
/** BR-F14-24: the sliding expiry moves at most once per minute. */
export const SLIDE_INTERVAL_MS = 60_000;
const NEW_DEVICE_WINDOW_DAYS = 90;
const USER_AGENT_MAX = 512;

export const ses = (id: string) => encodePublicId('cses', id);

/** The "family" of a user agent for new-device detection: the product tokens without versions. */
function uaFamily(userAgent: string | null): string {
  if (!userAgent) return '';
  return userAgent
    .replaceAll(/[\d._]+/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** The /24 (IPv4) or /48 (IPv6) network of an address. */
function ipNetwork(ip: string): string {
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':');
  return ip.split('.').slice(0, 3).join('.');
}

export type IssueSessionInput = {
  loginId: string;
  customerId: string;
  method: schema.CustomerAuthMethod;
  rememberMe: boolean;
  channelId: string | null;
  ip: string;
  userAgent: string | null;
};

/** `issue_session` (F14 §8.7) for a standard session. The caller presents the customer. */
export async function issueSession(
  deps: CustomerDependencies,
  context: OperationContext,
  settings: AccountSettings,
  input: IssueSessionInput,
): Promise<SessionToken> {
  const now = deps.now();
  const ttlMs = input.rememberMe
    ? settings.session_ttl_days * 86_400_000
    : settings.session_ttl_without_remember_hours * 3_600_000;
  const absolute = new Date(now.getTime() + settings.session_absolute_days * 86_400_000);
  const expires = new Date(Math.min(now.getTime() + ttlMs, absolute.getTime()));
  const userAgent = input.userAgent?.slice(0, USER_AGENT_MAX) ?? null;

  const newDevice = !(await knownDevice(input.customerId, input.ip, userAgent, now));
  const auth = await deps.shopperAuth.$context;
  const created = (await auth.internalAdapter.createSession(
    input.loginId,
    !input.rememberMe,
    {
      customer_id: input.customerId,
      kind: 'standard',
      auth_method: input.method,
      remember_me: input.rememberMe,
      channel_id: input.channelId,
      ipAddress: input.ip,
      userAgent,
      last_ip_address: input.ip,
      device_label: null,
      last_used_at: now,
      createdAt: now,
      expiresAt: expires,
      absolute_expires_at: absolute,
      impersonator_user_id: null,
      impersonation_reason: null,
    },
    true,
  )) as { id: string; token: string };

  await evictBeyondLimit(input.customerId, now);
  await db
    .update(schema.customer)
    .set({ last_login_at: now, failed_login_count: 0 })
    .where(eq(schema.customer.id, input.customerId));
  if (newDevice) {
    await recordTimeline(
      context.environment?.id ?? '',
      input.customerId,
      'signed_in_new_device',
      context,
      {
        data: { method: input.method, user_agent: userAgent },
      },
    );
  }
  await emit(context, 'customer.signed_in', input.customerId, {
    customer_id: cus(input.customerId),
    method: input.method,
    channel_id: input.channelId ? encodePublicId('chn', input.channelId) : null,
    new_device: newDevice,
    impersonation: false,
  });
  return {
    token: created.token,
    expires_at: expires.toISOString(),
    absolute_expires_at: absolute.toISOString(),
    session_id: ses(created.id),
  };
}

/** A session from the same user-agent family and /24 network in the last 90 days. */
async function knownDevice(
  customerId: string,
  ip: string,
  userAgent: string | null,
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - NEW_DEVICE_WINDOW_DAYS * 86_400_000);
  const rows = await db
    .select({ ip: schema.customerSession.ip_address, ua: schema.customerSession.user_agent })
    .from(schema.customerSession)
    .where(
      and(
        eq(schema.customerSession.customer_id, customerId),
        sql`${schema.customerSession.created_at} >= ${since}`,
      ),
    )
    .orderBy(sql`${schema.customerSession.created_at} desc`)
    .limit(200);
  const family = uaFamily(userAgent);
  const network = ipNetwork(ip);
  return rows.some((row) => uaFamily(row.ua) === family && ipNetwork(row.ip ?? '') === network);
}

/** Keeps at most 50 active sessions: the least recently used ones go first. */
async function evictBeyondLimit(customerId: string, now: Date): Promise<void> {
  await db.execute(sql`
    update customer_session set revoked_at = ${now}, revoked_reason = 'evicted'
    where id in (
      select id from customer_session
      where customer_id = ${customerId} and revoked_at is null
      order by last_used_at desc, created_at desc
      offset ${MAX_ACTIVE_SESSIONS}
    )`);
}

/**
 * Revokes the active sessions of a customer (all, or the one `sessionId`, or all but `exceptId`).
 * Returns how many ended.
 */
export async function revokeSessions(
  customerId: string,
  reason: RevokedReason,
  options: { sessionId?: string; exceptId?: string; now?: Date } = {},
): Promise<number> {
  const conditions = [
    eq(schema.customerSession.customer_id, customerId),
    sql`${schema.customerSession.revoked_at} is null`,
  ];
  if (options.sessionId) conditions.push(eq(schema.customerSession.id, options.sessionId));
  if (options.exceptId) conditions.push(sql`${schema.customerSession.id} <> ${options.exceptId}`);
  const rows = await db
    .update(schema.customerSession)
    .set({ revoked_at: options.now ?? new Date(), revoked_reason: reason })
    .where(and(...conditions))
    .returning({ id: schema.customerSession.id });
  return rows.length;
}

/** BR-F14-23/BR-F14-05: ends every session and emits `customer.sessions_revoked` when any ended. */
export async function revokeAllWithEvent(
  context: OperationContext,
  customerId: string,
  reason: RevokedReason,
  options: { exceptId?: string } = {},
): Promise<number> {
  const count = await revokeSessions(customerId, reason, options);
  if (count > 0) {
    await emit(context, 'customer.sessions_revoked', customerId, {
      customer_id: cus(customerId),
      reason,
      count,
    });
  }
  return count;
}

const tokenInvalid = () => customerError('CUSTOMER_TOKEN_INVALID');

async function statusOf(customerId: string): Promise<string | undefined> {
  const [owner] = await db
    .select({ status: schema.customer.status })
    .from(schema.customer)
    .where(eq(schema.customer.id, customerId))
    .limit(1);
  return owner?.status;
}

/** `validate(token)` of F14 §8.7, bound to the gateway as the `X-Customer-Token` validator. */
export function customerTokenValidator(deps: CustomerDependencies): CustomerTokenValidator {
  return async (token, request) => {
    const now = deps.now();
    const [session] = await db
      .select()
      .from(schema.customerSession)
      .where(eq(schema.customerSession.token, token))
      .limit(1)
      .for('update');
    if (!session) return { ok: false, error: tokenInvalid() };
    if (session.revoked_at !== null) {
      // AC-F14-05: the sessions of a disabled customer end at once, and say why while it lasts.
      if (
        session.revoked_reason === 'disabled' &&
        (await statusOf(session.customer_id)) === 'disabled'
      ) {
        return { ok: false, error: customerError('ACCOUNT_DISABLED') };
      }
      return { ok: false, error: tokenInvalid() };
    }
    if (now > session.expires_at || now > session.absolute_expires_at) {
      await db
        .update(schema.customerSession)
        .set({ revoked_at: now, revoked_reason: 'expired' })
        .where(eq(schema.customerSession.id, session.id));
      return { ok: false, error: tokenInvalid() };
    }
    const status = await statusOf(session.customer_id);
    if (status !== 'active') {
      const reason = status === 'disabled' ? 'disabled' : 'deleted';
      await revokeSessions(session.customer_id, reason, { now });
      return {
        ok: false,
        error: status === 'disabled' ? customerError('ACCOUNT_DISABLED') : tokenInvalid(),
      };
    }
    let expiresAt = session.expires_at;
    if (
      session.kind === 'standard' &&
      now.getTime() - session.last_used_at.getTime() >= SLIDE_INTERVAL_MS
    ) {
      const settings = await loadAccountSettings(session.environment_id);
      const ttlMs = session.remember_me
        ? settings.session_ttl_days * 86_400_000
        : settings.session_ttl_without_remember_hours * 3_600_000;
      expiresAt = new Date(Math.min(now.getTime() + ttlMs, session.absolute_expires_at.getTime()));
      await db
        .update(schema.customerSession)
        .set({ last_used_at: now, expires_at: expiresAt, last_ip_address: request.ip })
        .where(eq(schema.customerSession.id, session.id));
    }
    return { ok: true, session: principalOf(session, expiresAt) };
  };
}

function principalOf(session: SessionRow, expiresAt: Date): CustomerSessionPrincipal {
  return {
    customerId: session.customer_id,
    loginId: session.customer_login_id,
    sessionId: session.id,
    kind: session.kind,
    impersonatorUserId: session.impersonator_user_id,
    expiresAt,
    authenticatedAt: session.created_at,
  };
}

/** `customer.token_verify` (06 AU-22): reads only; never slides the expiry. */
export async function verifySessionToken(token: string, now: Date) {
  const [session] = await db
    .select()
    .from(schema.customerSession)
    .where(
      and(
        eq(schema.customerSession.token, token),
        sql`${schema.customerSession.revoked_at} is null`,
      ),
    )
    .limit(1);
  if (!session || now > session.expires_at || now > session.absolute_expires_at) return null;
  const [owner] = await db
    .select({ status: schema.customer.status })
    .from(schema.customer)
    .where(eq(schema.customer.id, session.customer_id))
    .limit(1);
  if (owner?.status !== 'active') return null;
  return session;
}

export function presentSession(row: SessionRow) {
  return {
    id: ses(row.id),
    kind: row.kind,
    auth_method: row.auth_method,
    device_label: row.device_label,
    ip_address: row.ip_address,
    last_ip_address: row.last_ip_address,
    channel_id: row.channel_id ? encodePublicId('chn', row.channel_id) : null,
    created_at: row.created_at.toISOString(),
    last_used_at: row.last_used_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    absolute_expires_at: row.absolute_expires_at.toISOString(),
  };
}
