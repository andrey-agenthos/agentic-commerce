import { and, db, eq, schema, sql } from '@commerce/db';
import { customerEligible } from './engine/engine.js';
import type { EngineContext } from './engine/types.js';
import { identityOf, type Identity } from './identity.js';
import { units } from './money.js';
import { codeUsage, voucherUsage } from './usage.js';

// F13 §8.8.1 the static checks of a code, in the order of the spec (the first failure wins). The
// engine runs them on every evaluation, so a code that stops being valid (its limit consumed by
// another order, its voucher paused) is refused on the next repricing; `discount.validate_code`
// runs them with the attach checks (already applied, codes per checkout) when a code is entered.

export type ListingRow = typeof schema.voucherChannelListing.$inferSelect;

export type FoundCode = {
  code: schema.VoucherCodeRow;
  voucher: schema.VoucherRow;
  /** The voucher's listing in the channel; null when it is not usable there. */
  listing: ListingRow | null;
};

export type CodeFailure = { error: string; params: Record<string, string> };

/** The checkout a code is entered on (§8.8.1 attach checks). */
export type AttachState = {
  /** Codes already attached (normalized). */
  attached: readonly string[];
  maxCodes: number;
};

/** The code (case-insensitive) with its voucher and the voucher's listing in the channel. */
export async function findCode(code: string, channelId: string): Promise<FoundCode | null> {
  const [found] = await db
    .select({ code: schema.voucherCode, voucher: schema.voucher })
    .from(schema.voucherCode)
    .innerJoin(schema.voucher, eq(schema.voucher.id, schema.voucherCode.voucher_id))
    .where(sql`upper(${schema.voucherCode.code}::text) = ${code.toUpperCase()}`)
    .limit(1);
  if (!found) return null;
  const [listing] = await db
    .select()
    .from(schema.voucherChannelListing)
    .where(
      and(
        eq(schema.voucherChannelListing.voucher_id, found.voucher.id),
        eq(schema.voucherChannelListing.channel_id, channelId),
      ),
    )
    .limit(1);
  return { ...found, listing: listing ?? null };
}

const fail = (error: string, params: Record<string, string> = {}): CodeFailure => ({
  error,
  params,
});

/** BR-F13-29: the code is assigned to this identity (customer id or normalized email). */
function isAssignee(code: schema.VoucherCodeRow, identity: Identity): boolean {
  return (
    (code.assigned_customer_id !== null && code.assigned_customer_id === identity.customerId) ||
    (code.assigned_email !== null &&
      identity.email !== null &&
      code.assigned_email.toLowerCase() === identity.email)
  );
}

/**
 * §8.8.1 static checks; null when the code may be attached. Usage counts are live (BR-F13-18)
 * without the reservations of `ctx.checkout_id`.
 */
export async function staticCheck(
  found: FoundCode,
  ctx: EngineContext,
  attach?: AttachState,
): Promise<CodeFailure | null> {
  const { code: c, voucher: v, listing } = found;
  const now = ctx.now.getTime();
  // Draft and archived vouchers do not leak their existence.
  if (v.status === 'draft' || v.status === 'archived') return fail('VOUCHER_NOT_FOUND');
  if (v.status === 'paused' || !c.is_active) return fail('VOUCHER_INACTIVE');
  const startsAt = c.starts_at ?? v.starts_at;
  if (startsAt !== null && new Date(startsAt).getTime() > now) {
    return fail('VOUCHER_NOT_STARTED', { starts_at: new Date(startsAt).toISOString() });
  }
  const ended = (at: Date | null) => at !== null && new Date(at).getTime() <= now;
  if (v.status === 'ended' || ended(c.expires_at) || ended(v.ends_at)) {
    return fail('VOUCHER_EXPIRED');
  }
  if (!listing) return fail('VOUCHER_NOT_AVAILABLE_IN_CHANNEL');
  if (listing.currency !== ctx.channel.currency) return fail('VOUCHER_CURRENCY_MISMATCH');
  if (attach) {
    if (attach.attached.some((other) => other.toUpperCase() === c.code.toUpperCase())) {
      return fail('VOUCHER_ALREADY_APPLIED');
    }
    if (attach.attached.length >= attach.maxCodes) {
      return fail('VOUCHER_MAX_CODES_REACHED', { max: String(attach.maxCodes) });
    }
  }
  // BR-F13-30: never through the storefront; there it is simply not found.
  if (v.staff_only && ctx.surface === 'storefront') return fail('VOUCHER_NOT_FOUND');
  const identity = identityOf(ctx.customer);
  const usage = (await voucherUsage([v.id], ctx.now, ctx.checkout_id, identity)).get(v.id);
  if (v.usage_limit !== null && (usage?.count ?? 0) >= v.usage_limit) {
    return fail('VOUCHER_USAGE_LIMIT_REACHED');
  }
  if (c.max_uses !== null) {
    const used = (await codeUsage([c.id], ctx.now, ctx.checkout_id)).get(c.id) ?? 0;
    if (used >= c.max_uses) return fail('VOUCHER_CODE_ALREADY_USED');
  }
  if (c.assigned_customer_id !== null || c.assigned_email !== null) {
    if (identity === null) return fail('VOUCHER_REQUIRES_EMAIL');
    if (!isAssignee(c, identity)) return fail('VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER');
  }
  if (v.requires_login && !ctx.customer?.is_authenticated) return fail('VOUCHER_REQUIRES_LOGIN');
  if (v.max_uses_per_customer !== null) {
    if (identity === null) return fail('VOUCHER_REQUIRES_EMAIL');
    if ((usage?.customer_count ?? 0) >= v.max_uses_per_customer) {
      return fail('VOUCHER_CUSTOMER_LIMIT_REACHED');
    }
  }
  if (v.new_customers_only && (ctx.customer?.prior_orders_count ?? 0) > 0) {
    return fail('VOUCHER_NEW_CUSTOMERS_ONLY');
  }
  const eligible = customerEligible(v, ctx);
  if (!eligible.ok) {
    // Segments and tiers need an identified customer (BR-F13-23).
    if (eligible.detail === 'login') return fail('VOUCHER_REQUIRES_LOGIN');
    return fail('VOUCHER_CUSTOMER_NOT_ELIGIBLE', {
      reason: eligible.detail === 'excluded_group' ? 'group' : eligible.detail,
    });
  }
  const budget = units(v.budget_amounts[ctx.channel.id]);
  if (budget !== null) {
    const used =
      (units(v.discount_totals[ctx.channel.id]) ?? 0n) +
      (units(usage?.reserved[ctx.channel.id]) ?? 0n);
    if (used >= budget) return fail('VOUCHER_BUDGET_EXHAUSTED');
  }
  return null;
}
