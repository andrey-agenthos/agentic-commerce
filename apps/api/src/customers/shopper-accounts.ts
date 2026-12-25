import {
  checkShopperPassword,
  emailKey,
  hashShopperPassword,
  rateLimited,
  verifyShopperPassword,
} from '@commerce/auth';
import { ApiError, customerError } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { redirectAllowed, type AccountSettings } from './account-settings.js';
import { recordTimeline } from './lookup.js';
import type { ChannelLinks, CustomerDependencies } from './ports.js';
import { cus } from './present.js';

// Shared pieces of the F14.3 flows: who acts, rate limits, password rules, the login and its
// password credential (Better Auth's user and account), and proving an email address.

type CustomerRow = schema.CustomerRow;
type LoginRow = schema.CustomerLoginRow;
type IdentityRow = schema.CustomerIdentityRow;

/** Storefront writes are made by the shopper: audit, timeline and events name the customer. */
export function asCustomer(context: OperationContext, customerId: string): OperationContext {
  return {
    ...context,
    principal: { ...context.principal, actor: { type: 'customer', id: customerId } },
  };
}

/** F14 §14 storefront limits, per environment. `[window seconds, attempts]`. */
export const SHOPPER_LIMITS = {
  registerIp: [3600, 10],
  signInIp: [60, 20],
  signInEmail: [60, 10],
  mailEmail: [3600, 5],
  mailIp: [3600, 20],
} as const satisfies Record<string, readonly [number, number]>;

type Bucket = readonly [key: string, limit: readonly [number, number]];

export async function consumeLimits(
  deps: CustomerDependencies,
  context: OperationContext,
  buckets: readonly Bucket[],
): Promise<void> {
  const environment = environmentOf(context);
  for (const [key, [window, attempts]] of buckets) {
    const result = await deps.abuse.consume(`shopper:${environment.id}:${key}`, window, attempts);
    if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
  }
}

export const signInBuckets = (ip: string, email: string): Bucket[] => [
  [`signin:ip:${ip}`, SHOPPER_LIMITS.signInIp],
  [`signin:email:${emailKey(email)}`, SHOPPER_LIMITS.signInEmail],
];
export const mailBuckets = (ip: string, email: string): Bucket[] => [
  [`mail:email:${emailKey(email)}`, SHOPPER_LIMITS.mailEmail],
  [`mail:ip:${ip}`, SHOPPER_LIMITS.mailIp],
];

const PASSWORD_ERRORS = {
  too_short: 'PASSWORD_TOO_SHORT',
  too_long: 'PASSWORD_TOO_LONG',
  similar_to_email: 'PASSWORD_SIMILAR_TO_EMAIL',
} as const;

/** BR-F14-17: length, similarity to the email, and the breached corpus (fails open when unknown). */
export async function assertPasswordAllowed(
  deps: CustomerDependencies,
  settings: AccountSettings,
  password: string,
  email: string,
  field: string,
): Promise<void> {
  const problem = checkShopperPassword(password, email, settings.password_min_length);
  if (problem) {
    throw customerError(PASSWORD_ERRORS[problem], field, {
      min_length: settings.password_min_length,
    });
  }
  if (settings.password_check_breached) {
    const result = await deps.breach.check(password);
    if (result !== 'unknown' && result.breached) throw customerError('PASSWORD_BREACHED', field);
  }
}

export function assertRedirect(url: string | undefined, settings: AccountSettings): void {
  if (url !== undefined && !redirectAllowed(url, settings.allowed_redirect_urls)) {
    throw customerError('INVALID_REDIRECT_URL', 'redirect_url');
  }
}

export async function channelOrFail(
  deps: CustomerDependencies,
  ref: string,
  field: string,
): Promise<ChannelLinks> {
  const channel = await deps.references.channelLinks(ref);
  if (!channel) throw notFound(field);
  return channel;
}

let dummyHash: Promise<string> | undefined;
/** BR-F14-18: an unknown email costs the same argon2 work as a known one. */
export async function dummyVerify(password: string): Promise<void> {
  dummyHash ??= hashShopperPassword('not-a-real-password-for-timing-only');
  await verifyShopperPassword(await dummyHash, password);
}

/** A live (active or disabled) customer by normalized email, locked. */
export async function liveCustomerByEmail(
  email: string,
  lock = true,
): Promise<CustomerRow | undefined> {
  const query = db
    .select()
    .from(schema.customer)
    .where(
      and(
        eq(schema.customer.email, email),
        sql`${schema.customer.status} IN ('active','disabled')`,
      ),
    )
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

export async function customerById(id: string, lock = true): Promise<CustomerRow | undefined> {
  const query = db.select().from(schema.customer).where(eq(schema.customer.id, id)).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

export async function loginOf(customerId: string): Promise<LoginRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.customerLogin)
    .where(eq(schema.customerLogin.customer_id, customerId))
    .limit(1);
  return row;
}

export async function credentialOf(loginId: string): Promise<IdentityRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.customerIdentity)
    .where(
      and(
        eq(schema.customerIdentity.customer_login_id, loginId),
        eq(schema.customerIdentity.provider, 'credential'),
      ),
    )
    .limit(1);
  return row;
}

/** Creates the login (Better Auth's user) of a customer through the shopper instance (06 §6.3). */
export async function createLogin(
  deps: CustomerDependencies,
  customer: CustomerRow,
  confirmed: boolean,
): Promise<LoginRow> {
  const auth = await deps.shopperAuth.$context;
  const created = (await auth.internalAdapter.createUser(
    {
      email: customer.email,
      name: '',
      emailVerified: confirmed,
      customer_id: customer.id,
    },
    { method: 'email-password' },
  )) as { id: string };
  const login = await loginOf(customer.id);
  if (login?.id !== created.id) throw new ApiError({ code: 'INTERNAL' });
  return login;
}

/** Sets (or first creates) the password credential of a login: argon2id, BR-F14-16. */
export async function setPassword(
  deps: CustomerDependencies,
  loginId: string,
  password: string,
  now: Date,
): Promise<void> {
  const hash = await hashShopperPassword(password);
  const existing = await credentialOf(loginId);
  if (!existing) {
    const auth = await deps.shopperAuth.$context;
    await auth.internalAdapter.createAccount({
      accountId: loginId,
      providerId: 'credential',
      userId: loginId,
      password: hash,
    });
  }
  await db
    .update(schema.customerIdentity)
    .set({
      password_hash: hash,
      password_algo: 'argon2id',
      password_changed_at: now,
      must_change_password: false,
    })
    .where(
      and(
        eq(schema.customerIdentity.customer_login_id, loginId),
        eq(schema.customerIdentity.provider, 'credential'),
      ),
    );
}

/**
 * The shopper proved the email (a confirmation, reset or set-password link): the login and the
 * customer are confirmed, and a guest profile becomes a registered account (F14 §8.9 claim).
 */
export async function proveEmail(
  deps: CustomerDependencies,
  context: OperationContext,
  customer: CustomerRow,
  login: LoginRow,
): Promise<CustomerRow> {
  const environment = environmentOf(context);
  const now = deps.now();
  if (!login.is_email_confirmed) {
    await db
      .update(schema.customerLogin)
      .set({ is_email_confirmed: true, pending_referral: null })
      .where(eq(schema.customerLogin.id, login.id));
  }
  if (customer.is_email_confirmed && !customer.is_guest_profile) return customer;
  const [updated] = await db
    .update(schema.customer)
    .set({
      is_email_confirmed: true,
      email_confirmed_at: customer.email_confirmed_at ?? now,
      is_guest_profile: false,
      version: sql`${schema.customer.version} + 1`,
      updated_by_type: 'customer',
      updated_by_id: customer.id,
    })
    .where(eq(schema.customer.id, customer.id))
    .returning();
  if (!updated) throw notFound();
  if (!customer.is_email_confirmed) {
    await recordTimeline(environment.id, customer.id, 'account_confirmed', context);
    await emit(context, 'customer.account_confirmed', customer.id, {
      customer_id: cus(customer.id),
    });
  }
  if (customer.is_guest_profile) {
    const ordersLinked = await deps.orders.ordersOf(customer.id);
    await recordTimeline(environment.id, customer.id, 'account_claimed', context, {
      data: { orders_linked: ordersLinked },
    });
    await emit(context, 'customer.account_claimed', customer.id, {
      customer_id: cus(customer.id),
      orders_linked: ordersLinked,
    });
  }
  // F20.11: the friend's code given at registration waited for this proof.
  if (login.pending_referral) {
    await deps.signupReferrals.apply(context, {
      customerId: customer.id,
      code: login.pending_referral.code,
      channelId: login.pending_referral.channel_id,
    });
  }
  return updated;
}

/** BR-F14-19: each lock within 24 h doubles the duration, at most 24 h. */
export async function lockDurationMinutes(
  customerId: string,
  baseMinutes: number,
  now: Date,
): Promise<number> {
  const since = new Date(now.getTime() - 86_400_000);
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.customerEvent)
    .where(
      and(
        eq(schema.customerEvent.customer_id, customerId),
        eq(schema.customerEvent.type, 'login_locked'),
        sql`${schema.customerEvent.occurred_at} >= ${since}`,
      ),
    );
  const previous = row?.count ?? 0;
  return Math.min(1440, baseMinutes * 2 ** Math.min(previous, 10));
}
