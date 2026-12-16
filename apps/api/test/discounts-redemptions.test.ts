import { MemoryAbuseStore, type AbuseStore } from '@commerce/auth';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commitDiscounts,
  releaseOrder,
  reservationSweeper,
  reserveDiscounts,
  type RedemptionTarget,
} from '../src/discounts/redemptions.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F13.10 code validation and redemption accounting: `discount.validate_code` (static checks in
 * order, inactive attached codes, AC-F13-13, AC-F13-14), reservations of single-use codes and their
 * expiry (AC-F13-15, sweeper), the hard check at commit under concurrency (AC-F13-16, no
 * over-redemption), budget and limit end transitions (AC-F13-17), release on order cancellation
 * (AC-F13-19) and the redemptions of a voucher (list, release).
 */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let variantId: string;

// Only the per-checkout attempt bucket counts here: every request of the test comes from one IP.
const memory = new MemoryAbuseStore();
const abuse: AbuseStore = {
  consume: (key, window, limit) =>
    key.includes(':ip:')
      ? Promise.resolve({ allowed: true, retryAfterSeconds: 0 })
      : memory.consume(key, window, limit),
  addDistinct: (key, member, window) => memory.addDistinct(key, member, window),
  setFlag: (key, ttl) => memory.setFlag(key, ttl),
  hasFlag: (key) => memory.hasFlag(key),
};

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000);
const unique = (base: string) => `${base}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();

type Validation = {
  code: string;
  outcome: 'applied' | 'inactive' | 'rejected';
  error_code: string | null;
  params: Record<string, string>;
  voucher_id: string | null;
  voucher_code_id: string | null;
};
type Made = { voucherId: string; voucherUuid: string; code: string; codeUuid: string };

/** An active voucher (10 % off the order in PL) with one shared code. */
async function voucher(body: Json = {}, listing: Json = {}): Promise<Made> {
  const code = unique('V');
  const made = ok<{ id: string }>(
    await call('POST', '/voucher', {
      name: uniqueName('Voucher'),
      type: 'entire_order',
      reward_value_type: 'percentage',
      reward_value: '10',
      channel_listings: [{ channel_id: pl.id, ...listing }],
      code,
      ...body,
    }),
    201,
  );
  ok(await call('POST', `/voucher/${made.id}/activate`));
  const [row] = await app.inEnvironment(() =>
    db
      .select({ id: schema.voucherCode.id })
      .from(schema.voucherCode)
      .where(sql`upper(${schema.voucherCode.code}::text) = ${code}`),
  );
  return {
    voucherId: made.id,
    voucherUuid: decodePublicId('vch', made.id) as string,
    code,
    codeUuid: row?.id as string,
  };
}

async function promotion(body: Json): Promise<string> {
  const made = ok<{ id: string }>(
    await call('POST', '/promotion', {
      name: uniqueName('Limited'),
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 10,
          channels: [{ channel_id: pl.id }],
        },
      ],
      ...body,
    }),
    201,
  );
  ok(await call('POST', `/promotion/${made.id}/activate`));
  return decodePublicId('prm', made.id) as string;
}

const validate = async (code: string, body: Json = {}, quantity = 4): Promise<Validation> =>
  ok<Validation>(
    await call('POST', '/discount/validate-code', {
      channel: pl.id,
      lines: [{ line_id: 'l1', variant_id: variantId, quantity }],
      code,
      ...body,
    }),
  );

const target = (over: Partial<RedemptionTarget> = {}): RedemptionTarget => ({
  checkoutId: newId(),
  channelId: pl.uuid,
  currency: 'PLN',
  customer: null,
  applied: [],
  codeIds: [],
  now: new Date(),
  ...over,
});

const voucherApplied = (made: Made, amount = 200_000n): RedemptionTarget['applied'][number] => ({
  source: 'voucher',
  source_id: made.voucherUuid,
  promotion_rule_id: null,
  voucher_code_id: made.codeUuid,
  amount,
  application_count: null,
});

const promotionApplied = (id: string, amount = 200_000n): RedemptionTarget['applied'][number] => ({
  source: 'promotion',
  source_id: id,
  promotion_rule_id: null,
  voucher_code_id: null,
  amount,
  application_count: null,
});

/** Runs a commit in its own transaction; resolves to the error code when it fails. */
const commit = (t: RedemptionTarget, orderId = newId()) =>
  app
    .inEnvironment(() => commitDiscounts({ ...t, orderId }))
    .then(
      () => 'ok',
      (error: unknown) =>
        (error as { items?: { code: string }[] }).items?.[0]?.code ?? (error as Error).message,
    );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-redemptions', discounts: { abuse } });
  pl = await app.seedChannel('PL', 'PLN');
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'checkouts:write',
    'settings:write',
  ]);
  const productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  const categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Socks') }),
    201,
  ).id;
  const product = ok<{ variants: { id: string }[] }>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName('Socks'),
      status: 'active',
      primary_category: categoryId,
      channel_listings: [
        {
          channel: pl.id,
          is_published: true,
          published_at: minutesFromNow(-5).toISOString(),
          available_for_purchase_at: minutesFromNow(-1).toISOString(),
        },
      ],
      variants: [
        {
          sku: `RED-${newId().slice(0, 8)}`,
          channel_listings: [{ channel: pl.id, price: '50.00' }],
        },
      ],
    }),
    201,
  );
  variantId = product.variants[0]?.id as string;
}, 180_000);
afterAll(() => app.stop());

describe('discount.validate_code', () => {
  it('attaches a code inactive below its min spend and applies it once the cart reaches it (AC-F13-13)', async () => {
    const made = await voucher({}, { min_spent_amount: '200.00' });
    const below = await validate(` ${made.code.toLowerCase()} `, {}, 3);
    expect(below).toMatchObject({
      code: made.code,
      outcome: 'inactive',
      error_code: 'VOUCHER_MIN_SPEND_NOT_REACHED',
      params: { missing_amount: '50.00' },
      voucher_id: made.voucherId,
    });
    // The code stays attached; the next pricing applies it without re-entry.
    const priced = ok<{ voucher_code_states: { status: string }[] }>(
      await call('POST', '/discount/evaluate', {
        channel: pl.id,
        lines: [{ line_id: 'l1', variant_id: variantId, quantity: 4 }],
        voucher_codes: [made.code],
      }),
    );
    expect(priced.voucher_code_states[0]?.status).toBe('applied');
    expect((await validate(made.code, {}, 4)).outcome).toBe('applied');
  });

  it('rejects an expired code and does not attach it (AC-F13-14)', async () => {
    const made = await voucher();
    await app.inEnvironment(() =>
      db
        .update(schema.voucherCode)
        .set({ expires_at: minutesFromNow(-1) })
        .where(eq(schema.voucherCode.id, made.codeUuid)),
    );
    expect(await validate(made.code)).toMatchObject({
      outcome: 'rejected',
      error_code: 'VOUCHER_EXPIRED',
      voucher_id: null,
    });
  });

  it('runs the static checks in order', async () => {
    expect((await validate('NO-SUCH-CODE')).error_code).toBe('VOUCHER_NOT_FOUND');
    expect((await validate('bad code!')).error_code).toBe('VOUCHER_NOT_FOUND');
    const paused = await voucher();
    ok(await call('POST', `/voucher/${paused.voucherId}/pause`));
    expect((await validate(paused.code)).error_code).toBe('VOUCHER_INACTIVE');

    const later = await voucher();
    await app.inEnvironment(() =>
      db
        .update(schema.voucherCode)
        .set({ starts_at: minutesFromNow(60) })
        .where(eq(schema.voucherCode.id, later.codeUuid)),
    );
    const notStarted = await validate(later.code);
    expect(notStarted.error_code).toBe('VOUCHER_NOT_STARTED');
    expect(notStarted.params['starts_at']).toBeDefined();

    const elsewhere = await voucher();
    await app.inEnvironment(() =>
      db
        .delete(schema.voucherChannelListing)
        .where(eq(schema.voucherChannelListing.voucher_id, elsewhere.voucherUuid)),
    );
    expect((await validate(elsewhere.code)).error_code).toBe('VOUCHER_NOT_AVAILABLE_IN_CHANNEL');

    const one = await voucher();
    const two = await voucher();
    expect((await validate(one.code, { voucher_codes: [one.code] })).error_code).toBe(
      'VOUCHER_ALREADY_APPLIED',
    );
    // `max_codes_per_checkout` defaults to 1.
    expect(await validate(two.code, { voucher_codes: [one.code] })).toMatchObject({
      error_code: 'VOUCHER_MAX_CODES_REACHED',
      params: { max: '1' },
    });

    const staff = await voucher({ staff_only: true });
    expect((await validate(staff.code)).error_code).toBe('VOUCHER_NOT_FOUND');
    expect((await validate(staff.code, { surface: 'admin_checkout' })).outcome).toBe('applied');

    const login = await voucher({ requires_login: true });
    expect((await validate(login.code)).error_code).toBe('VOUCHER_REQUIRES_LOGIN');

    const perCustomer = await voucher({ max_uses_per_customer: 1 });
    expect((await validate(perCustomer.code)).error_code).toBe('VOUCHER_REQUIRES_EMAIL');

    const fresh = await voucher({ new_customers_only: true });
    expect(
      (await validate(fresh.code, { customer: { email: 'old@example.ba', prior_orders_count: 3 } }))
        .error_code,
    ).toBe('VOUCHER_NEW_CUSTOMERS_ONLY');
  });

  it('refuses a second code when the two do not combine', async () => {
    ok(await call('PATCH', '/discount-settings', { max_codes_per_checkout: 2 }));
    try {
      const first = await voucher();
      const second = await voucher({ combines_with_other_vouchers: true });
      expect(await validate(second.code, { voucher_codes: [first.code] })).toMatchObject({
        outcome: 'rejected',
        error_code: 'VOUCHER_NOT_COMBINABLE_WITH_CODE',
        params: { other_code: first.code },
      });
    } finally {
      ok(await call('PATCH', '/discount-settings', { max_codes_per_checkout: 1 }));
    }
  });

  it('limits attempts per checkout (VOUCHER_RATE_LIMITED)', async () => {
    const checkout = encodePublicId('chk', newId());
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await validate('NOPE-1234', { checkout_id: checkout })).error_code).toBe(
        'VOUCHER_NOT_FOUND',
      );
    }
    const limited = await call('POST', '/discount/validate-code', {
      channel: pl.id,
      lines: [],
      code: 'NOPE-1234',
      checkout_id: checkout,
    });
    expect(limited.status).toBe(429);
    expect(errorOf(limited)?.code).toBe('VOUCHER_RATE_LIMITED');
  });
});

describe('reservations (AC-F13-15)', () => {
  it('blocks a single-use code reserved by another checkout until that reservation expires', async () => {
    const made = await voucher({ default_code_max_uses: 1 });
    const a = newId();
    const reserved = await app.inEnvironment(() =>
      reserveDiscounts(
        target({ checkoutId: a, applied: [voucherApplied(made)], codeIds: [made.codeUuid] }),
      ),
    );
    expect(reserved.reserved_until.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
    // A itself may still use it; B may not.
    expect((await validate(made.code, { checkout_id: encodePublicId('chk', a) })).outcome).toBe(
      'applied',
    );
    expect(
      (await validate(made.code, { checkout_id: encodePublicId('chk', newId()) })).error_code,
    ).toBe('VOUCHER_CODE_ALREADY_USED');

    // A never completes: once its TTL passes, B can use the code, and the sweeper releases A's row.
    await app.inEnvironment(() =>
      db
        .update(schema.voucherRedemption)
        .set({ reserved_until: minutesFromNow(-1) })
        .where(eq(schema.voucherRedemption.checkout_id, a)),
    );
    expect(
      (await validate(made.code, { checkout_id: encodePublicId('chk', newId()) })).outcome,
    ).toBe('applied');
    expect(await reservationSweeper().tick()).toBeGreaterThanOrEqual(1);
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.voucherRedemption).where(eq(schema.voucherRedemption.checkout_id, a)),
    );
    expect(row).toMatchObject({ status: 'released', release_reason: 'checkout_expired' });
    expect((await app.eventsOf('voucher.code_released')).length).toBeGreaterThanOrEqual(1);
  });

  it('refreshes its own reservation and releases what the checkout no longer uses', async () => {
    const made = await voucher();
    const promo = await promotion({ max_redemptions: 5 });
    const checkoutId = newId();
    const full = target({
      checkoutId,
      applied: [voucherApplied(made), promotionApplied(promo)],
      codeIds: [made.codeUuid],
    });
    await app.inEnvironment(() => reserveDiscounts(full));
    await app.inEnvironment(() => reserveDiscounts(full));
    await app.inEnvironment(() =>
      reserveDiscounts({ ...full, applied: [promotionApplied(promo)], codeIds: [] }),
    );
    const rows = await app.inEnvironment(async () => ({
      vouchers: await db
        .select()
        .from(schema.voucherRedemption)
        .where(eq(schema.voucherRedemption.checkout_id, checkoutId)),
      promotions: await db
        .select()
        .from(schema.promotionRedemption)
        .where(eq(schema.promotionRedemption.checkout_id, checkoutId)),
    }));
    expect(rows.vouchers.map((row) => [row.status, row.release_reason])).toEqual([
      ['released', 'discount_removed'],
    ]);
    expect(rows.promotions.map((row) => row.status)).toEqual(['reserved']);
  });
});

describe('commit under concurrency (AC-F13-16)', () => {
  it('gives the last unit of a promotion to exactly one of two concurrent orders', async () => {
    const promo = await promotion({ max_redemptions: 1 });
    const results = await Promise.all([
      commit(target({ applied: [promotionApplied(promo)] })),
      commit(target({ applied: [promotionApplied(promo)] })),
    ]);
    expect(results.sort()).toEqual(['DISCOUNT_NO_LONGER_AVAILABLE', 'ok']);
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.promotion).where(eq(schema.promotion.id, promo)),
    );
    expect(row).toMatchObject({
      redemption_count: 1,
      status: 'ended',
      end_reason: 'redemption_limit_reached',
    });
    const redeemed = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.promotionRedemption)
        .where(eq(schema.promotionRedemption.promotion_id, promo)),
    );
    expect(redeemed.filter((r) => r.status === 'redeemed')).toHaveLength(1);
    const exhausted = await app.eventsOf('promotion.budget_exhausted');
    expect(exhausted.some((event) => event.subject_id === promo)).toBe(true);
  });

  it('never redeems a voucher beyond its usage limit, whatever the concurrency', async () => {
    const made = await voucher({ usage_limit: 3 });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        commit(target({ applied: [voucherApplied(made)], codeIds: [made.codeUuid] })),
      ),
    );
    expect(results.filter((r) => r === 'ok')).toHaveLength(3);
    expect(results.filter((r) => r === 'DISCOUNT_NO_LONGER_AVAILABLE')).toHaveLength(5);
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.voucher).where(eq(schema.voucher.id, made.voucherUuid)),
    );
    expect(row).toMatchObject({
      usage_count: 3,
      status: 'ended',
      end_reason: 'redemption_limit_reached',
      discount_totals: { [pl.uuid]: '60.0000' },
    });
    const [code] = await app.inEnvironment(() =>
      db.select().from(schema.voucherCode).where(eq(schema.voucherCode.id, made.codeUuid)),
    );
    expect(code?.use_count).toBe(3);
    const redeemed = (await app.eventsOf('voucher.code_redeemed')).filter(
      (event) => event.subject_id === made.voucherUuid,
    );
    expect(redeemed).toHaveLength(3);
  });

  it("turns the checkout's reservation into the redemption and ignores it in the count", async () => {
    const made = await voucher({ default_code_max_uses: 1 });
    const checkoutId = newId();
    const t = target({ checkoutId, applied: [voucherApplied(made)], codeIds: [made.codeUuid] });
    await app.inEnvironment(() => reserveDiscounts(t));
    expect(await commit(t)).toBe('ok');
    const rows = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.voucherRedemption)
        .where(eq(schema.voucherRedemption.voucher_code_id, made.codeUuid)),
    );
    expect(rows.map((row) => row.status)).toEqual(['redeemed']);
    expect(
      await commit(target({ applied: [voucherApplied(made)], codeIds: [made.codeUuid] })),
    ).toBe('DISCOUNT_NO_LONGER_AVAILABLE');
  });

  it('ends a promotion whose budget the order used up (AC-F13-17)', async () => {
    const promo = await promotion({ budget_amounts: { [pl.id]: '1000.00' } });
    await app.inEnvironment(() =>
      db
        .update(schema.promotion)
        .set({ discount_totals: { [pl.uuid]: '980.0000' } })
        .where(eq(schema.promotion.id, promo)),
    );
    expect(await commit(target({ applied: [promotionApplied(promo, 200_000n)] }))).toBe('ok');
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.promotion).where(eq(schema.promotion.id, promo)),
    );
    expect(row).toMatchObject({
      status: 'ended',
      end_reason: 'budget_exhausted',
      discount_totals: { [pl.uuid]: '1000.0000' },
    });
  });
});

describe('release on order cancellation (AC-F13-19)', () => {
  it('releases a once-per-customer redemption so the customer can use the code again', async () => {
    const made = await voucher({ max_uses_per_customer: 1 });
    const customer = { email: 'jan.kowalski+x@gmail.com' };
    const orderId = newId();
    expect(
      await commit(
        target({
          customer: { id: null, email: customer.email },
          applied: [voucherApplied(made)],
          codeIds: [made.codeUuid],
        }),
        orderId,
      ),
    ).toBe('ok');
    expect(
      (await validate(made.code, { customer: { email: 'jankowalski@gmail.com' } })).error_code,
    ).toBe('VOUCHER_CUSTOMER_LIMIT_REACHED');

    expect(await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'))).toBe(1);
    expect((await validate(made.code, { customer })).outcome).toBe('applied');
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.voucher).where(eq(schema.voucher.id, made.voucherUuid)),
    );
    expect(row).toMatchObject({ usage_count: 0, discount_totals: { [pl.uuid]: '0.0000' } });

    // The redemptions of the voucher show the release; releasing again is refused.
    const page = ok<{ items: { id: string; status: string; release_reason: string | null }[] }>(
      await call('GET', `/voucher/${made.voucherId}/redemptions`),
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ status: 'released', release_reason: 'order_cancelled' });
    const again = await call('POST', `/voucher-redemption/${page.items[0]?.id ?? ''}/release`, {});
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('STATE_TRANSITION');
  });

  it('keeps redemptions when the setting says so, and releases one by hand', async () => {
    ok(await call('PATCH', '/discount-settings', { release_redemption_on_order_cancel: false }));
    try {
      const made = await voucher();
      const orderId = newId();
      expect(
        await commit(
          target({ applied: [voucherApplied(made)], codeIds: [made.codeUuid] }),
          orderId,
        ),
      ).toBe('ok');
      expect(await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'))).toBe(0);
      const page = ok<{ items: { id: string; status: string }[] }>(
        await call('GET', `/voucher/${made.voucherId}/redemptions`),
      );
      expect(page.items[0]?.status).toBe('redeemed');
      const released = ok<{ status: string; release_reason: string }>(
        await call('POST', `/voucher-redemption/${page.items[0]?.id ?? ''}/release`, {}),
      );
      expect(released).toMatchObject({ status: 'released', release_reason: 'manual' });
    } finally {
      ok(await call('PATCH', '/discount-settings', { release_redemption_on_order_cancel: true }));
    }
  });
});
