import {
  ApiError,
  decodePublicId,
  discountError,
  encodePublicId,
  resolveList,
  type discountValidateCode,
  type ListSpec,
  type ValidateCodeResult,
  type VoucherRedemption,
  type voucherRedemptionRelease,
  type voucherRedemptions,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { normalizeCode } from './codes.js';
import { loadDiscountConfig } from './engine/config.js';
import { findCardByCode, gcId, unusableReason } from './gift-cards.js';
import { evaluateItemsAndOrder, evaluateShipping } from './engine/engine.js';
import { engineContextOf } from './evaluate.handlers.js';
import type { DiscountDependencies } from './ports.js';
import { releaseVoucherRedemption } from './redemptions.js';
import { loadSettings } from './settings.js';
import { findCode, staticCheck } from './validate.js';
import { findVoucher, inList } from './voucher.handlers.js';

// F13 §8.8.1 code entry (`discount.validate_code`) and §9.3 redemptions of a voucher (list and
// release), slice F13.10. Reservations and commits are service calls of F15/F18
// (`redemptions.ts`), not operations.

/** §8.8.1 attempt limits: `[window seconds, attempts]` per checkout and per IP. */
export const CODE_ATTEMPT_LIMITS = {
  checkout: [600, 10],
  ip: [600, 30],
} as const;

const rejected = (
  code: string,
  error: string,
  params: Record<string, string> = {},
): ValidateCodeResult => ({
  code,
  outcome: 'rejected',
  error_code: error,
  params,
  voucher_id: null,
  voucher_code_id: null,
  gift_card_id: null,
});

async function consumeAttempts(
  deps: DiscountDependencies,
  context: OperationContext,
  checkoutId: string | null,
): Promise<void> {
  const environment = environmentOf(context);
  const buckets: [string, readonly [number, number]][] = [
    [`ip:${context.request.ip}`, CODE_ATTEMPT_LIMITS.ip],
  ];
  if (checkoutId) buckets.unshift([`checkout:${checkoutId}`, CODE_ATTEMPT_LIMITS.checkout]);
  for (const [key, [window, attempts]] of buckets) {
    const result = await deps.abuse.consume(
      `code_attempt:${environment.id}:${key}`,
      window,
      attempts,
    );
    if (!result.allowed) {
      throw discountError('VOUCHER_RATE_LIMITED', 'code', {
        retry_after_seconds: result.retryAfterSeconds,
      });
    }
  }
}

function presentRedemption(row: schema.VoucherRedemptionRow): VoucherRedemption {
  return {
    id: encodePublicId('vrd', row.id),
    voucher_id: encodePublicId('vch', row.voucher_id),
    voucher_code_id: encodePublicId('vcc', row.voucher_code_id),
    code: row.code,
    channel_id: encodePublicId('chn', row.channel_id),
    currency: row.currency,
    checkout_id: row.checkout_id ? encodePublicId('chk', row.checkout_id) : null,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    customer_email: row.customer_email,
    discount_amount: row.discount_amount,
    status: row.status,
    reserved_until: row.reserved_until?.toISOString() ?? null,
    redeemed_at: row.redeemed_at?.toISOString() ?? null,
    released_at: row.released_at?.toISOString() ?? null,
    release_reason: (row.release_reason as VoucherRedemption['release_reason']) ?? null,
    is_draft_order: row.is_draft_order,
    created_at: row.created_at.toISOString(),
  };
}

const REDEMPTION_LIST_SPEC: ListSpec = {
  filters: {
    voucher_code_id: ['eq', 'in'],
    status: ['eq', 'neq', 'in', 'nin'],
    order_id: ['eq', 'in'],
    customer_id: ['eq', 'in'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const REDEMPTION_SORT: SortColumns = { id: sql`id`, created_at: sql`created_at` };
const REDEMPTION_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'vrd' },
  voucher_code_id: { expr: sql`voucher_code_id`, type: 'uuid', prefix: 'vcc' },
  status: { expr: sql`status`, type: 'text' },
  order_id: { expr: sql`order_id`, type: 'uuid', prefix: 'ord' },
  customer_id: { expr: sql`customer_id`, type: 'uuid', prefix: 'cus' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};

export function redemptionHandlers(deps: DiscountDependencies) {
  const validateCode = (async (input, context) => {
    const environment = environmentOf(context);
    const checkoutId = input.checkout_id
      ? (decodePublicId('chk', input.checkout_id) ?? null)
      : null;
    await consumeAttempts(deps, context, checkoutId);
    const code = normalizeCode(input.code);
    if (code === null) return rejected(input.code.trim(), 'VOUCHER_NOT_FOUND');
    const attached = input.voucher_codes.flatMap((raw) => {
      const normalized = normalizeCode(raw);
      return normalized === null ? [] : [normalized];
    });
    const ctx = await engineContextOf(deps, environment, { ...input, voucher_codes: attached });
    const settings = await loadSettings(environment.id);
    const found = await findCode(code, ctx.channel.id);
    if (!found) {
      // §8.8.1 legacy path: a usable gift card of the checkout currency and channel is a tender
      // (F15 attaches it); any other gift card answers like an unknown code (no existence leak).
      const card = await findCardByCode(
        deps.giftCardKeys,
        environment.id,
        input.code,
        settings.gift_card_code_prefix,
      );
      if (
        card &&
        unusableReason(card, {
          currency: ctx.channel.currency,
          channelId: ctx.channel.id,
          now: ctx.now,
        }) === null
      ) {
        return {
          code,
          outcome: 'gift_card',
          error_code: null,
          params: card.pin_hash === null ? {} : { requires_pin: 'true' },
          voucher_id: null,
          voucher_code_id: null,
          gift_card_id: gcId(card.id),
        };
      }
      return rejected(code, 'VOUCHER_NOT_FOUND');
    }
    const failure = await staticCheck(found, ctx, {
      attached,
      maxCodes: settings.max_codes_per_checkout,
    });
    if (failure) return rejected(found.code.code, failure.error, failure.params);
    // BR-F13-17: with more than one code, every pair must combine.
    for (const other of attached) {
      const otherFound = await findCode(other, ctx.channel.id);
      if (!otherFound || otherFound.voucher.id === found.voucher.id) continue;
      if (
        !found.voucher.combines_with_other_vouchers ||
        !otherFound.voucher.combines_with_other_vouchers
      ) {
        return rejected(found.code.code, 'VOUCHER_NOT_COMBINABLE_WITH_CODE', {
          other_code: otherFound.code.code,
        });
      }
    }
    const priced = {
      ...ctx,
      voucher_codes: [...attached, found.code.code],
      options: { trace: false },
    };
    const config = await loadDiscountConfig(environment.id, priced, {
      facts: deps.facts,
      gifts: deps.gifts,
    });
    const r1 = evaluateItemsAndOrder(priced, config);
    const result =
      input.shipping?.price === undefined
        ? r1
        : evaluateShipping(priced, config, r1, input.shipping.price);
    const state = result.voucher_code_states.at(-1);
    const ids = {
      voucher_id: encodePublicId('vch', found.voucher.id),
      voucher_code_id: encodePublicId('vcc', found.code.id),
    };
    if (!state || state.status === 'invalid') {
      return rejected(found.code.code, state?.error_code ?? 'VOUCHER_NOT_FOUND', state?.params);
    }
    if (state.status === 'applied') {
      return {
        code: found.code.code,
        outcome: 'applied',
        error_code: null,
        params: {},
        ...ids,
        gift_card_id: null,
      };
    }
    // §8.8.3: a cart-dependent failure attaches the code inactive (unless the setting is off).
    if (!settings.keep_inactive_codes_attached) {
      return rejected(found.code.code, state.error_code ?? 'VOUCHER_NOT_FOUND', state.params);
    }
    return {
      code: found.code.code,
      outcome: 'inactive',
      error_code: state.error_code,
      params: state.params,
      ...ids,
      gift_card_id: null,
    };
  }) satisfies OperationHandler<typeof discountValidateCode>;

  const list = (async (input, context) => {
    const environment = environmentOf(context);
    const voucher = await findVoucher(environment.id, input.voucher_id, { field: 'voucher_id' });
    const page = resolveList(input, REDEMPTION_LIST_SPEC);
    const cursorQuery = {
      op: 'voucher.redemptions',
      voucher: voucher.id,
      filter: input.filter ?? null,
      sort: page.sort,
    };
    const after = page.after ? context.cursors.verify(page.after, cursorQuery) : undefined;
    const base = sql`voucher_id = ${voucher.id} and ${predicateToSql(page.filter, REDEMPTION_FILTERS)}`;
    const found = await db.execute<{ id: string }>(sql`
      select id, created_at from voucher_redemption
      where ${base} and ${after ? keysetWhere(page.sort, after, REDEMPTION_SORT) : sql`true`}
      order by ${orderBy(page.sort, REDEMPTION_SORT)} limit ${page.first + 1}`);
    const built = buildPage(found.rows, page, cursorQuery, context.cursors);
    const ids = built.items.map((item) => item.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.voucherRedemption)
            .where(sql`${schema.voucherRedemption.id} in (${inList(ids)})`);
    const byId = new Map(rows.map((row) => [row.id, row]));
    let total: number | undefined;
    if (page.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from voucher_redemption where ${base}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    return {
      items: ids
        .map((id) => byId.get(id))
        .filter((row): row is schema.VoucherRedemptionRow => row !== undefined)
        .map(presentRedemption),
      page_info: built.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof voucherRedemptions>;

  const release = (async (input, context) => {
    const id = decodePublicId('vrd', input.id);
    if (id === undefined) throw notFound('id');
    const released = await releaseVoucherRedemption(id, input.reason, context);
    if (released === null) throw notFound('id');
    if (released === false) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: 'released', operation: 'voucher_redemption.release' },
      });
    }
    await writeAudit(deps.audit, context, {
      operation: 'voucher_redemption.release',
      action: 'update',
      resource: {
        type: 'voucher_redemption',
        id: released.id,
        display: released.code,
        parent: { type: 'voucher', id: released.voucher_id },
      },
      after: presentRedemption(released),
    });
    return presentRedemption(released);
  }) satisfies OperationHandler<typeof voucherRedemptionRelease>;

  return { validateCode, list, release };
}
