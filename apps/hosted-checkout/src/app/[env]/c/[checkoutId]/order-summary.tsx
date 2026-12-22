'use client';

import type { Checkout } from '@commerce/contracts';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type SubmitEvent } from 'react';
import type { ApiError } from '../../../../lib/api';
import { m } from '../../../../lib/messages';
import { isEditable, tendersOf } from '../../../../lib/summary';
import { errorText, money, translator, type UiMessages } from '../../../../lib/translate';
import { Input } from '../../../../shared/ui/input';
import {
  acceptPrices,
  addGiftCard,
  declineGift,
  promoCode,
  removeGiftCard,
  removeLine,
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
};

/** Where an error is shown: under the control that caused it (F30.6). */
type Area = 'lines' | 'code' | 'gift_card' | 'store_credit';

/** F30 §8.4 order summary (F30.6): lines, discount codes, gift cards, store credit and totals. */
export function OrderSummary({ environment, checkout: c, notice, locale, ui }: Props) {
  const t = translator(ui);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<{ area: Area; errors: ApiError[] } | null>(null);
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

  const priceChanged = c.problems.some((p) => p.code === 'PRICE_CHANGED');
  const minimum = c.problems.find((p) => p.code === 'MINIMUM_ORDER_AMOUNT_NOT_REACHED');
  const minimumOf = (key: string) => {
    const value = minimum?.details[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
  };
  const tenders = tendersOf(c.totals);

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
        const problems = line.problems.filter((p) => p.severity === 'blocking');
        return (
          <div className="hc-line-block" key={line.id}>
            <div className="hc-line">
              <span>
                {name}
                <br />
                <span className="hc-muted">{t.t(m.quantity, { quantity: line.quantity })}</span>
              </span>
              <span>{fmt(line.total.gross)}</span>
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
            {problems.map((p) => (
              <p className="hc-field-error" key={p.code}>
                {errorText(t, p.code, p.message, p.details)}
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

      <div className="hc-line">
        <span>{t.t(m.subtotal)}</span>
        <span>{fmt(c.totals.subtotal.gross)}</span>
      </div>
      {c.delivery ? (
        <div className="hc-line">
          <span>{t.t(m.shipping)}</span>
          <span>{fmt(c.totals.shipping.gross)}</span>
        </div>
      ) : null}
      {Number(c.totals.discount_total) > 0 && (
        <div className="hc-line">
          <span>{t.t(m.discount)}</span>
          <span>{fmt(String(-Number(c.totals.discount_total)))}</span>
        </div>
      )}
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

function textOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
