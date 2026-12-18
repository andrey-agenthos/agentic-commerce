import { discountError } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { CommittedFailure, type OperationContext } from '../gateway/handlers.js';
import { verifyCardPin } from './gift-card.handlers.js';
import {
  applyGiftCardTenders,
  attemptsBlocked,
  findCardByCode,
  recordFailedAttempt,
  unusableReason,
  type InactiveTender,
} from './gift-cards.js';
import { units } from './money.js';
import type { DiscountDependencies } from './ports.js';
import { loadSettings } from './settings.js';

// F13's side of F15 gift card tenders (F15 §8.7 `gift_card_add`, §8.1 step 8): the lookup of a
// typed code for a checkout, under the §8.11.2 brute-force limits and with one uniform answer for
// every card that cannot be used (BR-F15-36), and the step 8 application per attached card.

export type AttachableGiftCard = { giftCardId: string; last4: string };

/**
 * The card of `code` when it can pay in the checkout's currency and channel now. Every refusal
 * (unknown code, wrong or missing PIN, locked, inactive, expired, empty, other currency or
 * channel) is GIFT_CARD_INVALID after the constant-time floor; unknown codes and wrong PINs count
 * as failed attempts (the counters survive the refusal); a closed layer is GIFT_CARD_RATE_LIMITED.
 */
export async function findAttachableGiftCard(
  deps: Pick<DiscountDependencies, 'abuse' | 'audit' | 'giftCardKeys' | 'balanceCheckFloorMs'>,
  context: OperationContext,
  input: {
    code: string;
    pin?: string | undefined;
    checkoutId: string;
    channelId: string;
    currency: string;
    now: Date;
  },
): Promise<AttachableGiftCard> {
  const started = Date.now();
  const settle = async () => {
    const wait = started + deps.balanceCheckFloorMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  };
  const environment = environmentOf(context);
  const settings = await loadSettings(environment.id);
  const keys = {
    ip: context.request.ip,
    checkoutId: input.checkoutId,
    customerId: context.customer?.customerId ?? null,
  };
  const ipLimit = settings.balance_check_rate_limit_per_ip_per_hour;
  if (await attemptsBlocked(deps, environment.id, keys, ipLimit)) {
    await settle();
    throw discountError('GIFT_CARD_RATE_LIMITED', 'code');
  }
  const card = await findCardByCode(
    deps.giftCardKeys,
    environment.id,
    input.code,
    settings.gift_card_code_prefix,
    { lock: true },
  );
  const known =
    card !== undefined &&
    !(card.locked_until !== null && card.locked_until > input.now) &&
    (await verifyCardPin(deps, context, card, input.pin, input.now));
  if (card === undefined || !known) {
    await recordFailedAttempt(deps, environment.id, keys, ipLimit);
    await settle();
    throw new CommittedFailure(discountError('GIFT_CARD_INVALID', 'code'));
  }
  const reason = unusableReason(card, {
    currency: input.currency,
    channelId: input.channelId,
    now: input.now,
  });
  await settle();
  if (reason !== null) throw new CommittedFailure(discountError('GIFT_CARD_INVALID', 'code'));
  return { giftCardId: card.id, last4: card.code_last4 };
}

/** F15 §5.5 `inactive_reason` of an F13 reason (BR-F13-35). */
export type CheckoutGiftCardReason = NonNullable<schema.CheckoutGiftCardRow['inactive_reason']>;

function checkoutReason(reason: InactiveTender['reason']): CheckoutGiftCardReason {
  switch (reason) {
    case 'expired':
    case 'currency_mismatch':
    case 'channel_not_allowed':
    case 'cannot_pay_for_gift_card':
      return reason;
    case 'no_balance':
      return 'zero_balance';
    case 'not_active':
    case 'locked':
    case 'pin_required':
      return 'deactivated';
  }
}

export type CheckoutGiftCardTender = {
  giftCardId: string;
  applied: bigint;
  status: 'applied' | 'inactive';
  inactiveReason: CheckoutGiftCardReason | null;
  /** The card's balance now (display). */
  balance: bigint;
};

/**
 * Step 8 for the attached cards (attach order): what each pays towards `total`, or why it pays
 * nothing (`not_needed` when nothing is left to pay). Attached cards were PIN-checked on attach.
 */
export async function giftCardTendersOf(input: {
  giftCardIds: readonly string[];
  currency: string;
  channelId: string;
  total: bigint;
  giftCardProductTotal: bigint;
  now: Date;
}): Promise<{ cards: CheckoutGiftCardTender[]; applied: bigint }> {
  if (input.giftCardIds.length === 0) return { cards: [], applied: 0n };
  const result = await applyGiftCardTenders({
    giftCards: input.giftCardIds.map((id) => ({ id, pinVerified: true })),
    currency: input.currency,
    channelId: input.channelId,
    total: input.total,
    giftCardProductTotal: input.giftCardProductTotal,
    now: input.now,
  });
  const balances = new Map(
    (
      await db
        .select({ id: schema.giftCard.id, balance: schema.giftCard.current_balance_amount })
        .from(schema.giftCard)
        .where(inArray(schema.giftCard.id, [...input.giftCardIds]))
    ).map((row) => [row.id, units(row.balance) ?? 0n]),
  );
  const paid = new Map(result.tenders.map((tender) => [tender.gift_card_id, tender.amount]));
  const inactive = new Map(result.inactive.map((entry) => [entry.gift_card_id, entry.reason]));
  return {
    applied: result.gift_card_amount,
    cards: input.giftCardIds.map((id) => {
      const amount = paid.get(id) ?? 0n;
      const reason = inactive.get(id);
      return {
        giftCardId: id,
        applied: amount,
        status: amount > 0n ? 'applied' : 'inactive',
        inactiveReason:
          amount > 0n ? null : reason === undefined ? 'not_needed' : checkoutReason(reason),
        balance: balances.get(id) ?? 0n,
      };
    }),
  };
}
