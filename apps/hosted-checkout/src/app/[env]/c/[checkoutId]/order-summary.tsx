'use client';

import type { Checkout } from '@commerce/contracts';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type SubmitEvent } from 'react';
import type { ApiError } from '../../../../lib/api';
import { m } from '../../../../lib/messages';
import {
  giftChoicesOf,
  isEditable,
  loyaltyView,
  pointsToUse,
  shownRewards,
  tendersOf,
  totalsView,
  type GiftOptions,
  type LoyaltyQuote,
  type LoyaltyRewardOffer,
} from '../../../../lib/summary';
import {
  errorText,
  money,
  problemText,
  translator,
  type UiMessages,
} from '../../../../lib/translate';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import {
  acceptPrices,
  addGiftCard,
  applyPoints,
  applyReward,
  declineGift,
  promoCode,
  removeGiftCard,
  removeLine,
  removePoints,
  removeReward,
  selectGift,
  stepQuantity,
  setStoreCredit,
  type StepResult,
} from './actions';

type Props = {
  environment: string;
  checkout: Checkout;
  notice: string | null;
  locale: string | null;
  ui: UiMessages;
  /** F20 `checkout.loyalty_quote` for a signed-in shopper; null for a guest or when it failed. */
  loyalty: LoyaltyQuote | null;
  /** F15 `checkout.gift_options`; null when it failed. */
  giftOptions: GiftOptions | null;
};

/** Where an error is shown: under the control that caused it (F30.6). */
type Area = 'lines' | 'code' | 'gift_card' | 'store_credit' | 'loyalty';

/**
 * F30 §8.4 order summary (F30.6): lines, discount codes, gift cards, store credit, loyalty points
 * and totals.
 */
export function OrderSummary({
  environment,
  checkout: c,
  notice,
  locale,
  ui,
  loyalty,
  giftOptions,
}: Props) {
  const t = translator(ui);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<{ area: Area; errors: ApiError[] } | null>(null);
  const [pointsInvalid, setPointsInvalid] = useState(false);
  const fmt = (amount: string) => money(amount, c.currency, locale);

  const act = (area: Area, action: () => Promise<StepResult>, done?: () => void) => {
    start(async () => {
      const result = await action();
      if (!result.ok) {
        setFailed({ area, errors: result.errors });
        return;
      }
      setFailed(null);
      done?.();
      router.refresh();
    });
  };
  const errorsOf = (area: Area) =>
    failed?.area === area ? (
      <p className="hc-field-error" role="alert">
        {failed.errors
          .map((e) => errorText(t, e.code, e.message || t.t(m.error_generic)))
          .join(' ')}
      </p>
    ) : null;

  const onCode = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = textOf(new FormData(form), 'code');
    if (code.trim() === '') return;
    act(
      'code',
      () => promoCode(environment, c.id, code, false),
      () => {
        form.reset();
      },
    );
  };
  const onGiftCard = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const code = textOf(data, 'gift_card');
    if (code.trim() === '') return;
    act(
      'gift_card',
      () => addGiftCard(environment, c.id, code, textOf(data, 'gift_card_pin')),
      () => {
        form.reset();
      },
    );
  };

  const onPoints = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loyalty === null) return;
    const points = pointsToUse(textOf(new FormData(event.currentTarget), 'points'), loyalty);
    setPointsInvalid(points === null);
    if (points !== null) act('loyalty', () => applyPoints(environment, c.id, points));
  };
  const points = loyaltyView(loyalty);
  const rewards = shownRewards(loyalty);
  const onReward = (event: SubmitEvent<HTMLFormElement>, reward: LoyaltyRewardOffer) => {
    event.preventDefault();
    const variant = textOf(new FormData(event.currentTarget), 'variant');
    act('loyalty', () =>
      applyReward(environment, c.id, reward.id, variant === '' ? null : variant),
    );
  };

  const priceChanged = c.problems.some((p) => p.code === 'PRICE_CHANGED');
  const minimum = c.problems.find((p) => p.code === 'MINIMUM_ORDER_AMOUNT_NOT_REACHED');
  const minimumOf = (key: string) => {
    const value = minimum?.details[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
  };
  const tenders = tendersOf(c.totals);
  const sums = totalsView(c);

  return (
    <aside className="hc-summary" aria-labelledby="hc-summary">
      <h2 id="hc-summary">{t.t(m.summary)}</h2>
      {notice ? <p className="hc-muted">{notice}</p> : null}
      {priceChanged ? (
        <div className="hc-notice" role="status">
          <p>{t.t(m.price_changed)}</p>
          <button
            type="button"
            className="hc-button"
            disabled={pending}
            onClick={() => {
              act('lines', () => acceptPrices(environment, c.id));
            }}
          >
            {t.t(m.accept_prices)}
          </button>
        </div>
      ) : null}
      {minimum && minimumOf('minimum') !== null && minimumOf('missing') !== null ? (
        <div className="hc-notice" role="status">
          <p>
            {t.t(m.minimum_order, {
              minimum: fmt(minimumOf('minimum') ?? '0'),
              missing: fmt(minimumOf('missing') ?? '0'),
            })}
          </p>
        </div>
      ) : null}
      {c.lines.map((line) => {
        const name = line.variant?.product.name ?? line.variant?.name ?? '';
        const editable = isEditable(line);
        const giftChoices = giftChoicesOf(line, giftOptions);
        const problems = line.problems.filter((p) => p.severity === 'blocking');
        return (
          <div className="hc-line-block" key={line.id}>
            <div className="hc-line">
              <span>
                {name}
                <br />
                <span className="hc-muted">{t.t(m.quantity, { quantity: line.quantity })}</span>
              </span>
              <span>{fmt(String(sums.lineAmounts.get(line.id) ?? line.total.gross))}</span>
            </div>
            {editable ? (
              <div className="hc-line-actions">
                <button
                  type="button"
                  className="hc-small"
                  aria-label={t.t(m.decrease, { name })}
                  disabled={pending}
                  onClick={() => {
                    act('lines', () => stepQuantity(environment, c.id, line.id, line.quantity, -1));
                  }}
                >
                  {t.t(m.minus)}
                </button>
                <button
                  type="button"
                  className="hc-small"
                  aria-label={t.t(m.increase, { name })}
                  disabled={pending}
                  onClick={() => {
                    act('lines', () => stepQuantity(environment, c.id, line.id, line.quantity, 1));
                  }}
                >
                  {t.t(m.plus)}
                </button>
                <button
                  type="button"
                  className="hc-link"
                  disabled={pending}
                  onClick={() => {
                    act('lines', () => removeLine(environment, c.id, line.id));
                  }}
                >
                  {t.t(m.remove)}
                </button>
              </div>
            ) : null}
            {line.is_gift && line.gift_promotion_rule_id !== null ? (
              <div className="hc-line-actions">
                <span className="hc-muted">{t.t(m.gift)}</span>
                <button
                  type="button"
                  className="hc-link"
                  disabled={pending}
                  onClick={() => {
                    const rule = line.gift_promotion_rule_id;
                    if (rule !== null) act('lines', () => declineGift(environment, c.id, rule));
                  }}
                >
                  {t.t(m.decline_gift)}
                </button>
              </div>
            ) : null}
            {giftChoices.length === 0 ? null : (
              <Select
                key={line.variant?.id}
                aria-label={t.t(m.choose_gift)}
                disabled={pending}
                defaultValue={line.variant?.id}
                options={giftChoices}
                onChange={(event) => {
                  const rule = line.gift_promotion_rule_id;
                  const variant = event.currentTarget.value;
                  if (rule !== null)
                    act('lines', () => selectGift(environment, c.id, rule, variant));
                }}
              />
            )}
            {problems.map((p) => (
              <p className="hc-field-error" key={p.code}>
                {problemText(t, p)}
              </p>
            ))}
          </div>
        );
      })}
      {errorsOf('lines')}

      <form className="hc-inline-form" onSubmit={onCode}>
        <label className="hc-field">
          {t.t(m.promo_code)}
          <Input name="code" maxLength={100} autoComplete="off" />
        </label>
        <button className="hc-button" type="submit" disabled={pending}>
          {t.t(m.apply)}
        </button>
      </form>
      {errorsOf('code')}
      {c.promo_codes.map((code) => (
        <div className="hc-line" key={code.code}>
          <span>
            {code.code}
            {code.status === 'inactive' ? (
              <span className="hc-muted">
                <br />
                {code.error_code === null
                  ? t.t(m.code_inactive)
                  : errorText(t, code.error_code, t.t(m.code_inactive))}
              </span>
            ) : null}
          </span>
          <span className="hc-line-end">
            {code.status === 'applied' ? fmt(String(-Number(code.discount_amount))) : null}
            <button
              type="button"
              className="hc-link"
              disabled={pending}
              onClick={() => {
                act('code', () => promoCode(environment, c.id, code.code, true));
              }}
            >
              {t.t(m.remove)}
            </button>
          </span>
        </div>
      ))}

      <form className="hc-inline-form" onSubmit={onGiftCard}>
        <label className="hc-field">
          {t.t(m.gift_card)}
          <Input name="gift_card" maxLength={100} autoComplete="off" />
        </label>
        <label className="hc-field">
          {t.t(m.gift_card_pin)}
          <Input name="gift_card_pin" maxLength={20} autoComplete="off" inputMode="numeric" />
        </label>
        <button className="hc-button" type="submit" disabled={pending}>
          {t.t(m.apply)}
        </button>
      </form>
      {errorsOf('gift_card')}
      {c.gift_cards.map((card) => (
        <div className="hc-line" key={card.last4}>
          <span>{t.t(m.gift_card_ending, { last4: card.last4 })}</span>
          <span className="hc-line-end">
            {card.status === 'applied'
              ? fmt(String(-Number(card.applied_amount)))
              : t.t(m.gift_card_inactive)}
            <button
              type="button"
              className="hc-link"
              disabled={pending}
              onClick={() => {
                act('gift_card', () => removeGiftCard(environment, c.id, card.last4));
              }}
            >
              {t.t(m.remove)}
            </button>
          </span>
        </div>
      ))}

      {c.customer === null ? null : (
        <>
          {/* The page's checkbox pattern (no native control, FE-48a). */}
          <button
            type="button"
            role="checkbox"
            aria-checked={c.store_credit.requested}
            className="hc-option"
            disabled={pending}
            onClick={() => {
              act('store_credit', () =>
                setStoreCredit(environment, c.id, !c.store_credit.requested),
              );
            }}
          >
            <span>{t.t(m.store_credit)}</span>
          </button>
          {errorsOf('store_credit')}
        </>
      )}

      {loyalty === null || (points === 'hidden' && rewards.length === 0) ? null : (
        <section className="hc-loyalty" aria-labelledby="hc-loyalty">
          <h3 id="hc-loyalty">{t.t(m.loyalty)}</h3>
          {/* While points are held the row below says what is used; the balance would mislead. */}
          {points === 'applied' ? null : (
            <p className="hc-muted">
              {t.t(m.loyalty_balance, { points: loyalty.spendable_points })}
            </p>
          )}
          {points === 'applied' ? (
            <div className="hc-line">
              <span>{t.t(m.loyalty_applied, { points: loyalty.applied_points })}</span>
              {/* The amount is the loyalty row under the subtotal; shown once (F30.6). */}
              <span className="hc-line-end">
                <button
                  type="button"
                  className="hc-link"
                  disabled={pending}
                  onClick={() => {
                    act('loyalty', () => removePoints(environment, c.id));
                  }}
                >
                  {t.t(m.remove)}
                </button>
              </span>
            </div>
          ) : points === 'form' ? (
            <form className="hc-inline-form" onSubmit={onPoints}>
              <label className="hc-field">
                {t.t(m.loyalty_points)}
                <Input
                  name="points"
                  inputMode="numeric"
                  autoComplete="off"
                  defaultValue={String(loyalty.max_points)}
                  aria-describedby="hc-loyalty-range"
                />
                <span className="hc-muted" id="hc-loyalty-range">
                  {t.t(m.loyalty_range, {
                    min: loyalty.min_points,
                    max: loyalty.max_points,
                    step: loyalty.step,
                  })}
                </span>
              </label>
              <button className="hc-button" type="submit" disabled={pending}>
                {t.t(m.loyalty_use)}
              </button>
            </form>
          ) : points === 'reason' ? (
            <p className="hc-muted">{reasonText(t, loyalty.reason)}</p>
          ) : null}
          {pointsInvalid ? (
            <p className="hc-field-error" role="alert">
              {t.t(m.loyalty_invalid)}
            </p>
          ) : null}
          {rewards.length === 0 ? null : (
            <ul className="hc-rewards" aria-label={t.t(m.loyalty_rewards)}>
              {rewards.map((reward) => (
                <li key={reward.id}>
                  <form
                    className="hc-line"
                    onSubmit={(event) => {
                      onReward(event, reward);
                    }}
                  >
                    <span>
                      {reward.name}
                      <br />
                      <span className="hc-muted">
                        {reward.applied || reward.eligible
                          ? t.t(m.loyalty_reward_cost, { points: reward.points_cost })
                          : reward.points_missing > 0
                            ? t.t(m.loyalty_reward_missing, { points: reward.points_missing })
                            : t.t(m.loyalty_below_minimum_order)}
                      </span>
                      {!reward.applied && reward.eligible && reward.free_products.length > 1 ? (
                        <Select
                          name="variant"
                          aria-label={t.t(m.loyalty_reward_product, { name: reward.name })}
                          options={reward.free_products.map((product) => ({
                            value: product.variant_id,
                            label: [product.product_name, product.variant_name]
                              .filter(Boolean)
                              .join(' – '),
                          }))}
                        />
                      ) : null}
                    </span>
                    <span className="hc-line-end">
                      {reward.applied ? (
                        <button
                          type="button"
                          className="hc-link"
                          disabled={pending}
                          aria-label={t.t(m.loyalty_reward_remove, { name: reward.name })}
                          onClick={() => {
                            act('loyalty', () => removeReward(environment, c.id, reward.id));
                          }}
                        >
                          {t.t(m.remove)}
                        </button>
                      ) : reward.eligible ? (
                        <button
                          type="submit"
                          className="hc-link"
                          disabled={pending}
                          aria-label={t.t(m.loyalty_reward_use, { name: reward.name })}
                        >
                          {t.t(m.apply)}
                        </button>
                      ) : null}
                    </span>
                  </form>
                </li>
              ))}
            </ul>
          )}
          {errorsOf('loyalty')}
        </section>
      )}

      <div className="hc-line">
        <span>{t.t(m.subtotal)}</span>
        <span>{fmt(String(sums.subtotal))}</span>
      </div>
      {c.delivery ? (
        <div className="hc-line">
          <span>{t.t(m.shipping)}</span>
          <span>{fmt(c.totals.shipping.gross)}</span>
        </div>
      ) : null}
      {sums.orderDiscounts.map((discount) => (
        <div className="hc-line" key={discount.id} data-testid="hc-order-discount">
          <span>{discount.name === '' ? t.t(m.discount) : discount.name}</span>
          <span>{fmt(String(-discount.amount))}</span>
        </div>
      ))}
      <div className="hc-total">
        <span>{t.t(m.total)}</span>
        <span>{fmt(c.totals.total.gross)}</span>
      </div>
      {tenders.showAmountDue ? (
        <>
          {tenders.giftCards > 0 && (
            <div className="hc-line">
              <span>{t.t(m.gift_card)}</span>
              <span>{fmt(String(-Number(c.totals.gift_card_applied)))}</span>
            </div>
          )}
          {tenders.storeCredit > 0 && (
            <div className="hc-line">
              <span>{t.t(m.store_credit_applied)}</span>
              <span>{fmt(String(-Number(c.totals.store_credit_applied)))}</span>
            </div>
          )}
          <div className="hc-total">
            <span>{t.t(m.amount_due)}</span>
            <span>{fmt(c.totals.amount_due)}</span>
          </div>
        </>
      ) : null}
    </aside>
  );
}

/** Why a member cannot use points on this checkout (only the reasons `loyaltyView` shows). */
function reasonText(t: ReturnType<typeof translator>, reason: string | null): string {
  if (reason === 'below_minimum_order') return t.t(m.loyalty_below_minimum_order);
  if (reason === 'points_debt') return t.t(m.loyalty_points_debt);
  return t.t(m.loyalty_not_enough_points);
}

function textOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
